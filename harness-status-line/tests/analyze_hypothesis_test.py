#!/usr/bin/env python3
"""Tests for the hypothesis evaluation and the promotion of shared/statusline-analyze.py (docs/analysis-model-a2.md, Revision R1
slice 5: the index on the 5h limit in the accepted unit, the R1 gate, promotion into the profile; slice 6: the whole-day null
of the weekend window, the hysteresis of the daily runs, the renormalisation of the promoted speeds in the profile):
python3 tests/analyze_hypothesis_test.py

Logic tests build the cells of the evaluation directly (HypData: {limit: {(day, hour): [points, cost]}}) with a chosen burn rate
per window; the segment tests build history rows and unit buckets; the end-to-end tests run the analyzer as a subprocess in a fake
HOME under a temp folder (honours TMPDIR) with the synthetic axes of tests/burn_table_test.py, so nothing of the live
~/.local/state/harness-status-line is read or written.
"""
import importlib.util
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
ANALYZER = HERE.parent / "shared" / "statusline-analyze.py"
DAY = 86400
FIRST_DAY = 20003                 # an epoch day that is a Monday; (day + 3) % 7 = weekday, 0 = Mon
SPAN = 70                         # days of the long series: ten weekends, fifty weekdays
COST_PER_HOUR = 20.0
BASE_RATE = 1.0                   # 5h points per unit of cost
WK_PER_5H = 1 / 6.0               # wk points per 5h point (R1: rho ~ 6)
WEEKDAYS = (0, 1, 2, 3, 4)


def load_module(path: Path, name: str, home: Path | None = None):
    """A module from `path`; with `home` the analyzer computes its state paths under that HOME (at import)."""
    old = os.environ.get('HOME')
    if home is not None:
        os.environ['HOME'] = str(home)
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module                                      # dataclasses look the module up by name
        spec.loader.exec_module(module)
    finally:
        if old is not None:
            os.environ['HOME'] = old
    return module


def scaled(window_hours: tuple, weekdays: tuple, factor: float):
    """A rate function: BASE_RATE x factor inside the weekdays x [start, end) hours, BASE_RATE elsewhere."""
    return lambda weekday, hour: BASE_RATE * (factor if weekday in weekdays and window_hours[0] <= hour < window_hours[1] else 1.0)


def combined(*rates):
    """The product of several rate functions (each relative to BASE_RATE)."""
    def rate(weekday, hour):
        value = BASE_RATE
        for r in rates:
            value *= r(weekday, hour) / BASE_RATE
        return value
    return rate


class ModuleCase(unittest.TestCase):
    """Owns a fake home and the analyzer module imported under it."""

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix='hsl-hyp-test-'))
        self.home = self.tmp / 'home'
        self.state = self.home / '.local/state/harness-status-line/api.anthropic.com'
        self.state.mkdir(parents=True)
        self.mod = load_module(ANALYZER, 'statusline_analyze_hypothesis_under_test', self.home)

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def series(self, days: int, rate=lambda weekday, hour: BASE_RATE, seed: int = 7, wk_rate=None, first: int = FIRST_DAY):
        """HypData of `days` days from `first`, COST_PER_HOUR in every hour, 5h points = cost x rate(weekday, hour) x ~10 % noise;
        wk points = 5h points / 6 from `wk_rate` (default: the same rate) with its own noise."""
        rnd = random.Random(seed)
        wk_rate = wk_rate or rate
        five, wk = {}, {}
        for day in range(first, first + days):
            for hour in range(24):
                weekday = (day + 3) % 7
                five[(day, hour)] = [COST_PER_HOUR * rate(weekday, hour) * rnd.uniform(0.9, 1.1), COST_PER_HOUR]
                wk[(day, hour)] = [COST_PER_HOUR * wk_rate(weekday, hour) * WK_PER_5H * rnd.uniform(0.9, 1.1), COST_PER_HOUR]
        return self.mod.HypData({'5h': five, 'wk': wk}, self.mod.PLAIN_USD)

    def concat(self, *parts):
        """One HypData of several series (their days must not overlap)."""
        five, wk = {}, {}
        for p in parts:
            five.update(p.cells['5h']); wk.update(p.cells['wk'])
        return self.mod.HypData({'5h': five, 'wk': wk}, parts[0].unit)

    def candidates(self, data) -> dict:
        return {c['id']: c for c in self.mod.hypothesis_state(data, 1000)['candidates']}

    def counters(self, **ok) -> dict:
        """Gate counters that all pass, except those given False."""
        names = ('days_inside', 'days_control', 'weekends', 'ci_half_width', 'ci_outside_band', 'halves_stable', 'perm_pass')
        return {k: {'have': 1, 'need': 1, 'ok': ok.get(k, True)} for k in names}


class SeedTest(ModuleCase):
    def test_v2_state_with_the_r1_gate_and_the_unit(self) -> None:
        state = self.mod.hypothesis_state(self.series(8), 1000)
        self.assertEqual((state['v'], state['updated'], state['limit'], state['alongside']), (2, 1000, '5h', 'wk'))
        gate = state['gate']
        self.assertEqual((gate['limit'], gate['days_each_group'], gate['weekends'], gate['ci_half_width_max'], gate['ci_band'],
                          gate['ci_level'], gate['perm_placements'], gate['perm_p_max']), ('5h', 10, 3, 0.10, 0.15, 0.9, 500, 0.05))
        self.assertNotIn('usd', gate)                                                            # the $ floors of A2 2a are gone
        self.assertEqual(gate['demote_after_runs'], 3)
        self.assertEqual(set(gate['perm_null']), {'weekday window', 'weekend window'})
        self.assertEqual(state['unit']['name'], '$')
        self.assertEqual(state['unit']['basis'], 'plain $ (U not accepted)')
        spec = {c['id']: c for c in state['candidates']}
        self.assertEqual(list(spec), ['pub-wkday-13-19', 'pub-weekend', 'pub-wkday-00-08'])
        self.assertEqual([(c['published_label'], c['expect']) for c in spec.values()], [('peak', 'fast'), ('eco', 'slow'), ('eco', 'slow')])
        self.assertEqual(spec['pub-wkday-13-19']['window'], {'days': [0, 1, 2, 3, 4], 'hours': [[13, 19]]})
        self.assertEqual(spec['pub-weekend']['window'], {'days': [5, 6], 'hours': [[0, 24]]})
        self.assertEqual(spec['pub-wkday-00-08']['window'], {'days': [0, 1, 2, 3, 4], 'hours': [[0, 8]]})
        for c in spec.values():
            self.assertEqual(c['registered'], '2026-11-27')
            self.assertEqual(c['control'], {'id': 'wkday-normal', 'days': [0, 1, 2, 3, 4], 'hours': [[8, 13], [19, 24]]})
            self.assertEqual(set(c['wk']), {'index', 'ci', 'inside', 'outside', 'contradicts'})
            self.assertEqual(set(c['counters']), {'days_inside', 'days_control', 'weekends', 'ci_half_width', 'ci_outside_band',
                                                  'halves_stable', 'perm_pass'})

    def test_the_unit_is_recorded(self) -> None:
        unit = self.mod.Unit(0.2, (1.0, 1.0, 1.0, 4.0), 'U')
        data = self.mod.HypData(self.series(8).cells, unit)
        got = self.mod.hypothesis_state(data, 1)['unit']
        self.assertEqual((got['name'], got['basis'], got['alpha']), ('U', 'U, the unit the daily fit accepted', 0.2))
        self.assertEqual(got['multipliers'], {'opus': 1.0, 'sonnet': 1.0, 'haiku': 1.0, 'fable': 4.0})

    def test_the_registered_windows_cover_every_hour_once(self) -> None:
        """hyp_window_of: the seeds first, then the control; together they hold every hour of the week (no '-')."""
        self.assertEqual([w for w, _ in self.mod.HYP_WINDOWS], ['pub-wkday-13-19', 'pub-weekend', 'pub-wkday-00-08', 'wkday-normal'])
        monday = FIRST_DAY
        for day in range(monday, monday + 7):
            for hour in range(24):
                holders = [w for w, window in self.mod.HYP_WINDOWS if self.mod.hyp_inside(window, day, hour)]
                self.assertEqual(holders, [self.mod.hyp_window_of(day, hour)], (day, hour))

    def test_names_only_from_the_measured_index(self) -> None:
        self.assertEqual([self.mod.hyp_mode(x) for x in (None, 0.849, 0.85, 1.0, 1.15, 1.151)], [None, 'eco', None, None, None, 'peak'])


class GateTest(ModuleCase):
    def test_a_flat_series_with_enough_data_closes_as_flat(self) -> None:
        for c in self.candidates(self.series(SPAN)).values():
            self.assertEqual(c['verdict'], 'flat', c['id'])
            self.assertIsNone(c['mode'])
            self.assertFalse(c['contradicts_label'])

    def test_the_days_floor(self) -> None:
        """11 days from a Monday hold 9 weekdays, 12 days hold 10: a strong effect waits for the tenth day of each group."""
        peak = scaled((13, 19), WEEKDAYS, 2.0)
        short = self.candidates(self.series(11, peak))['pub-wkday-13-19']
        self.assertEqual(short['counters']['days_inside'], {'have': 9, 'need': 10, 'ok': False})
        self.assertEqual(short['counters']['days_control'], {'have': 9, 'need': 10, 'ok': False})
        self.assertEqual((short['verdict'], short['mode']), ('collecting', 'peak'))           # the sign is reported, not promoted
        enough = self.candidates(self.series(12, peak))['pub-wkday-13-19']
        self.assertEqual(enough['counters']['days_inside'], {'have': 10, 'need': 10, 'ok': True})
        self.assertEqual(enough['verdict'], 'promoted')

    def test_a_weekend_window_needs_three_weekends_and_ten_days(self) -> None:
        got = self.candidates(self.series(SPAN))
        self.assertEqual(got['pub-wkday-13-19']['counters']['weekends'], {'have': 0, 'need': 0, 'ok': True})
        self.assertEqual(got['pub-weekend']['counters']['weekends'], {'have': 10, 'need': 3, 'ok': True})
        short = self.candidates(self.series(14))['pub-weekend']                                 # 2 weekends, 4 weekend days
        self.assertEqual(short['counters']['weekends'], {'have': 2, 'need': 3, 'ok': False})
        self.assertEqual(short['counters']['days_inside'], {'have': 4, 'need': 10, 'ok': False})

    def test_the_half_width(self) -> None:
        stats = {'days': 20, 'weekends': 0}
        perm = {'evaluated': True, 'p': 0.002, 'n': 500}
        spec = self.mod.HYP_SEEDS[0]
        wide = self.mod.hyp_counters(spec, stats, stats, 1.45, (1.30, 1.60), [1.4, 1.5], perm)    # half-width 0.15
        self.assertEqual(wide['ci_half_width'], {'have': 0.15, 'max': 0.10, 'ok': False})
        self.assertTrue(wide['ci_outside_band']['ok'])
        self.assertEqual(self.mod.hyp_verdict(wide, (1.30, 1.60), perm, False), 'collecting')     # more days narrow it
        narrow = self.mod.hyp_counters(spec, stats, stats, 1.38, (1.30, 1.45), [1.4, 1.35], perm)
        self.assertTrue(narrow['ci_half_width']['ok'])
        self.assertEqual(self.mod.hyp_verdict(narrow, (1.30, 1.45), perm, False), 'promoted')

    def test_the_band(self) -> None:
        perm = {'evaluated': True, 'p': 0.002, 'n': 500}
        inside = self.counters(ci_outside_band=False)
        self.assertEqual(self.mod.hyp_verdict(inside, (0.90, 1.10), perm, False), 'flat')        # inside the band: closed
        self.assertEqual(self.mod.hyp_verdict(inside, (1.05, 1.25), perm, False), 'not_separable')   # narrow, straddles 1.15
        self.assertEqual(self.mod.hyp_verdict(self.counters(ci_outside_band=False, ci_half_width=False), (1.0, 1.5), perm, False),
                         'collecting')                                                            # wide and straddling: may still separate
        self.assertEqual(self.mod.hyp_verdict(self.counters(), None, perm, False), 'collecting')
        stats = {'days': 20, 'weekends': 0}
        touching = self.mod.hyp_counters(self.mod.HYP_SEEDS[0], stats, stats, 1.2, (1.15, 1.25), [1.2, 1.2], perm)
        self.assertFalse(touching['ci_outside_band']['ok'])                                      # the edge itself is inside the band

    def test_both_halves_on_the_side_of_the_ci(self) -> None:
        stats = {'days': 20, 'weekends': 0}
        perm = {'evaluated': True, 'p': 0.002, 'n': 500}
        split = self.mod.hyp_counters(self.mod.HYP_SEEDS[0], stats, stats, 1.35, (1.28, 1.42), [1.1, 1.6], perm)
        self.assertEqual(split['halves_stable'], {'have': 0, 'need': 1, 'ok': False})
        self.assertEqual(self.mod.hyp_verdict(split, (1.28, 1.42), perm, False), 'collecting')
        data = self.concat(self.series(28, seed=1), self.series(28, scaled((13, 19), WEEKDAYS, 2.0), seed=2, first=FIRST_DAY + 28))
        got = self.candidates(data)['pub-wkday-13-19']                                           # the effect only in the second half
        self.assertLess(got['halves'][0], 1.15)
        self.assertGreater(got['halves'][1], 1.15)
        self.assertFalse(got['counters']['halves_stable']['ok'])
        self.assertNotEqual(got['verdict'], 'promoted')

    def test_a_clear_fast_window_is_promoted_as_peak(self) -> None:
        got = self.candidates(self.series(SPAN, scaled((13, 19), WEEKDAYS, 2.0)))
        c = got['pub-wkday-13-19']
        self.assertEqual((c['verdict'], c['mode'], c['contradicts_label']), ('promoted', 'peak', False))
        self.assertAlmostEqual(c['index']['value'], 2.0, delta=0.05)
        self.assertLessEqual(c['index']['half_width'], 0.10)
        self.assertAlmostEqual(c['wk']['index'], 2.0, delta=0.1)
        self.assertFalse(c['wk']['contradicts'])
        self.assertTrue(c['perm']['evaluated'])
        self.assertLessEqual(c['perm']['p'], 0.05)
        self.assertEqual(c['perm']['n'], 500)
        self.assertTrue(all(item['ok'] for item in c['counters'].values()))
        self.assertEqual(got['pub-wkday-00-08']['verdict'], 'flat')                              # the other windows stay flat

    def test_a_published_peak_window_that_burns_slow_is_promoted_as_eco_and_flagged(self) -> None:
        c = self.candidates(self.series(SPAN, scaled((13, 19), WEEKDAYS, 0.5)))['pub-wkday-13-19']
        self.assertEqual((c['expect'], c['verdict'], c['mode'], c['contradicts_label']), ('fast', 'promoted', 'eco', True))

    def test_a_contradicting_weekly_limit_holds_the_promotion(self) -> None:
        data = self.series(SPAN, scaled((13, 19), WEEKDAYS, 2.0), wk_rate=scaled((13, 19), WEEKDAYS, 0.5))
        c = self.candidates(data)['pub-wkday-13-19']
        self.assertTrue(c['wk']['contradicts'])
        self.assertTrue(all(item['ok'] for item in c['counters'].values()))                      # not a gate item ...
        self.assertEqual(c['verdict'], 'candidate')                                              # ... but it holds the promotion
        self.assertEqual(self.mod.hyp_wk_contradicts(1.4, (0.7, 1.2)), False)                    # a wk CI over 1 is no contradiction
        self.assertEqual(self.mod.hyp_wk_contradicts(1.4, (0.7, 0.9)), True)
        self.assertEqual(self.mod.hyp_wk_contradicts(0.7, (1.1, 1.3)), True)
        self.assertIsNone(self.mod.hyp_wk_contradicts(0.7, None))


class PermutationTest(ModuleCase):
    def test_the_permutation_compares_with_the_control(self) -> None:
        """The night hours burn slowly, the control and the 13-19 window alike: against the control 13-19 is not unusual
        (against all other hours of the day, as in slice 1, it was), while 00-08 is."""
        got = self.candidates(self.series(SPAN, scaled((0, 8), WEEKDAYS, 0.3)))
        peak, night = got['pub-wkday-13-19'], got['pub-wkday-00-08']
        self.assertAlmostEqual(peak['index']['value'], 1.0, delta=0.03)
        self.assertGreater(peak['perm']['p'], 0.05)
        self.assertEqual(peak['verdict'], 'flat')
        self.assertLessEqual(night['perm']['p'], 0.05)
        self.assertEqual((night['verdict'], night['mode']), ('promoted', 'eco'))

    def test_the_observed_statistic_is_the_index(self) -> None:
        """The night hours (outside the window and the control) burn as fast as the window: against the control the window is
        1.3 and the permutation sees it (against all other hours of the day it would be ~1.15)."""
        data = self.series(SPAN, combined(scaled((13, 19), WEEKDAYS, 1.3), scaled((0, 8), WEEKDAYS, 1.3)))
        c = self.candidates(data)['pub-wkday-13-19']
        self.assertAlmostEqual(c['index']['value'], 1.3, delta=0.03)
        self.assertLessEqual(c['perm']['p'], 0.05)

    def test_a_slow_weekend_is_promoted_by_the_whole_day_null(self) -> None:
        """Owner decision 2026-11-27: the weekend null relabels whole days; with the shared hours only (the control's)."""
        got = self.candidates(self.series(SPAN, scaled((0, 24), (5, 6), 0.3)))['pub-weekend']
        perm = got['perm']
        self.assertEqual((perm['evaluated'], perm['null'], perm['n']), (True, 'days', 500))
        self.assertEqual(perm['hours'], [[8, 13], [19, 24]])                                     # the window holds 00-24, the control these
        self.assertAlmostEqual(perm['observed'], 0.3, delta=0.02)
        self.assertLessEqual(perm['p'], 0.05)
        self.assertEqual(got['counters']['perm_pass'], {'have': 1, 'need': 1, 'ok': True})
        self.assertEqual((got['verdict'], got['mode']), ('promoted', 'eco'))

    def test_a_flat_weekend_passes_no_permutation(self) -> None:
        got = self.candidates(self.series(SPAN))['pub-weekend']
        self.assertTrue(got['perm']['evaluated'])
        self.assertGreater(got['perm']['p'], 0.05)
        self.assertEqual(got['verdict'], 'flat')

    def test_the_weekend_null_sees_only_the_shared_hours(self) -> None:
        """The weekend burns slowly only at 00-08 UTC, hours the control does not hold: the gate index (all weekend hours against
        the control) sees it, the permutation statistic (08-13 + 19-24 only) does not, so the window is not promoted."""
        got = self.candidates(self.series(SPAN, scaled((0, 8), (5, 6), 0.1)))['pub-weekend']
        self.assertLess(got['index']['value'], 0.85)
        self.assertAlmostEqual(got['perm']['observed'], 1.0, delta=0.03)
        self.assertGreater(got['perm']['p'], 0.05)
        self.assertNotEqual(got['verdict'], 'promoted')

    def test_relabelling_keeps_the_number_of_weekend_days(self) -> None:
        """Every placement gives the window labels to as many days as the data have weekend days."""
        data = self.series(21)
        weekend_days = sum(1 for day in self.mod.hyp_days(data.cells['5h']) if (day + 3) % 7 >= 5)
        sizes = []
        rnd = random.Random(1)
        real_sample = rnd.sample

        def sample(population, k):
            sizes.append(k)
            return real_sample(population, k)
        rnd.sample = sample
        self.mod.hyp_perm(data.cells['5h'], self.mod.HYP_SEEDS[1].window, rnd)
        self.assertEqual((len(sizes), set(sizes)), (500, {weekend_days}))
        self.assertEqual(weekend_days, 6)

    def test_the_weekend_null_needs_both_kinds_of_day(self) -> None:
        weekdays_only = {k: v for k, v in self.series(14).cells['5h'].items() if (k[0] + 3) % 7 < 5}
        got = self.mod.hyp_perm(weekdays_only, self.mod.HYP_SEEDS[1].window, random.Random(1))
        self.assertEqual(got['evaluated'], False)
        self.assertIn('no window day', got['reason'])
        self.assertEqual(self.mod.hyp_hour_ranges([8, 9, 10, 12, 19, 23]), [[8, 11], [12, 13], [19, 20], [23, 24]])

    def test_no_cost_means_not_evaluated(self) -> None:
        got = self.candidates(None)['pub-wkday-13-19']
        self.assertEqual(got['perm']['evaluated'], False)
        self.assertEqual(got['verdict'], 'collecting')
        self.assertIsNone(got['index']['value'])
        self.assertIsNone(got['mode'])


class PromotionTest(ModuleCase):
    def slot_window(self, slot: int) -> tuple:
        """(weekday, UTC hour) of a slot of the week (epoch hour % 168)."""
        return (slot // 24 + 3) % 7, slot % 24

    def test_promotion_writes_the_modes_profile_for_an_eco_and_a_peak_window(self) -> None:
        data = self.series(SPAN, combined(scaled((13, 19), WEEKDAYS, 1.5), scaled((0, 8), WEEKDAYS, 0.6)))
        state = self.mod.hypothesis_state(data, 1000)
        got = {c['id']: c for c in state['candidates']}
        self.assertEqual([(c['verdict'], c['mode']) for c in got.values()], [('promoted', 'peak'), ('flat', None), ('promoted', 'eco')])
        promotions = self.mod.hyp_promotions(state)
        self.assertEqual([(p.id, p.mode) for p in promotions], [('pub-wkday-13-19', 'peak'), ('pub-wkday-00-08', 'eco')])
        peak, eco = (round(got[i]['index']['value'] * 100) for i in ('pub-wkday-13-19', 'pub-wkday-00-08'))
        self.assertAlmostEqual(peak, 150, delta=4)
        self.assertAlmostEqual(eco, 60, delta=3)
        lines = self.mod.profile_text('L2', '5000', 7, 0.1, 14.0, promotions).split('\n')
        self.assertEqual(len(lines), 9)                                                          # 8 lines + the final newline
        self.assertEqual(lines[2], '%d - %d' % (eco, peak))
        self.assertEqual(lines[5], 'modes')
        l4, l5, l8 = lines[3].split(), lines[4], lines[7].split()
        self.assertEqual((len(l4), len(l5), len(l8)), (168, 168, 168))
        for slot in range(168):
            weekday, hour = self.slot_window(slot)
            if weekday < 5 and 13 <= hour < 19:
                want = ('2', str(peak), str(peak))
            elif weekday < 5 and hour < 8:
                want = ('0', str(eco), str(eco))
            else:
                want = ('1', '100', '0')
            self.assertEqual((l5[slot], l4[slot], l8[slot]), want, slot)

    def test_profile_json_names_the_promoted_windows(self) -> None:
        state = self.mod.hypothesis_state(self.series(SPAN, scaled((0, 8), WEEKDAYS, 0.6)), 1000)
        factors = self.mod.burn_factors_of(state)
        self.assertEqual((factors['shape'], factors['promoted'], factors['limit'], factors['unit']), ('modes', ['pub-wkday-00-08'], '5h', '$'))
        self.assertEqual(factors['candidates']['pub-wkday-00-08']['verdict'], 'promoted')
        self.assertIn('wk_index', factors['candidates']['pub-wkday-00-08'])

    def test_l3_takes_the_cautious_index_of_one_mode(self) -> None:
        window = self.mod.HypWindow(WEEKDAYS, ((0, 8),))
        weekend = self.mod.HypWindow((5, 6), ((0, 24),))
        l3 = self.mod.profile_modes([self.mod.Promotion('a', window, 0.6, 'eco'), self.mod.Promotion('b', weekend, 0.8, 'eco')])[0]
        self.assertEqual(l3, '80 - -')

    def test_demotion_back_to_flat(self) -> None:
        """The same windows on a longer history where the effect faded: nothing promoted, the profile is flat again."""
        strong = self.series(21, scaled((13, 19), WEEKDAYS, 2.0), seed=3)
        self.assertEqual([p.id for p in self.mod.hyp_promotions(self.mod.hypothesis_state(strong, 1))], ['pub-wkday-13-19'])
        faded = self.concat(strong, self.series(56, seed=4, first=FIRST_DAY + 21))
        state = self.mod.hypothesis_state(faded, 2)
        c = {c['id']: c for c in state['candidates']}['pub-wkday-13-19']
        self.assertNotEqual(c['verdict'], 'promoted')
        self.assertEqual(self.mod.hyp_promotions(state), [])
        lines = self.mod.profile_text('L2', '5000', 7, 0.1, 14.0, self.mod.hyp_promotions(state)).split('\n')
        self.assertEqual(lines[2:6] + [lines[7]], ['- - -', ' '.join(['100'] * 168), '1' * 168, 'flat', ' '.join(['0'] * 168)])
        self.assertEqual(self.mod.burn_factors_of(state)['shape'], 'flat')

    def test_nothing_but_the_verdict_promotes(self) -> None:
        state = self.mod.hypothesis_state(self.series(SPAN, scaled((0, 8), WEEKDAYS, 0.6)), 1000)
        for c in state['candidates']:
            c['verdict'] = 'candidate'
        self.assertEqual(self.mod.hyp_promotions(state), [])
        self.assertEqual(self.mod.hyp_promotions(None), [])
        self.assertEqual(self.mod.profile_modes([])[3], 'flat')


class HysteresisTest(ModuleCase):
    """Owner decision 2026-11-27: promotion needs the full gate; a promoted window is demoted at once when its index is inside
    1 +/- 0.15, or when the gate fails on 3 consecutive daily runs; a passing run resets the count; the count advances once per
    UTC day of the daily run (hyp_hysteresis over the last hypothesis.json)."""
    DAY0 = 1795564800                    # a UTC midnight; the run of day n at `hour` = DAY0 + n days + hour

    def setUp(self) -> None:
        super().setUp()
        self.passing = self.mod.hypothesis_state(self.series(SPAN, scaled((13, 19), WEEKDAYS, 1.5)), 0)
        self.path = str(self.state / 'hypothesis.json')

    def run_day(self, n: int, verdict: str = 'promoted', index: float = 1.5, hour: int = 0) -> dict:
        """One daily run on day n: the gate's state with the window's verdict / index set, the hysteresis over the file, the
        result written as the daily run does. -> the window's candidate."""
        state = json.loads(json.dumps(self.passing))
        state['updated'] = self.DAY0 + n * DAY + hour * 3600
        c = state['candidates'][0]
        c['verdict'], c['index']['value'], c['mode'] = verdict, index, self.mod.hyp_mode(index)
        state = self.mod.hyp_hysteresis(state, self.mod.hypothesis_read(self.path))
        self.mod.hypothesis_write(state, self.path)
        return state['candidates'][0]

    def test_promotion_needs_the_full_gate(self) -> None:
        held = self.run_day(0, 'candidate')
        self.assertEqual((held['verdict'], held['hysteresis']['promoted_since']), ('candidate', None))
        got = self.run_day(1)
        self.assertEqual((got['verdict'], got['gate_verdict'], got['hysteresis']['change']), ('promoted', 'promoted', 'promoted'))
        self.assertEqual(got['hysteresis']['promoted_since'], self.mod.hyp_day(self.DAY0 + DAY))
        self.assertEqual((got['hysteresis']['mode'], got['hysteresis']['fail_streak']), ('peak', 0))
        self.assertEqual([p.id for p in self.mod.hyp_promotions(self.mod.hypothesis_read(self.path))], ['pub-wkday-13-19'])

    def test_one_or_two_failing_runs_keep_it_the_third_demotes(self) -> None:
        self.run_day(0)
        for n, streak in ((1, 1), (2, 2)):
            got = self.run_day(n, 'collecting', 1.4)
            self.assertEqual((got['verdict'], got['gate_verdict']), ('promoted', 'collecting'))
            self.assertEqual(got['hysteresis']['fail_streak'], streak)
            self.assertEqual(got['hysteresis']['promoted_since'], self.mod.hyp_day(self.DAY0))
            self.assertEqual(len(self.mod.hyp_promotions({'candidates': [got]})), 1)               # still in the profile
        got = self.run_day(3, 'not_separable', 1.4)
        self.assertEqual((got['verdict'], got['hysteresis']['promoted_since'], got['hysteresis']['fail_streak']),
                         ('not_separable', None, 0))
        self.assertIn('3 runs in a row', got['hysteresis']['change'])
        self.assertEqual(self.mod.hyp_promotions({'candidates': [got]}), [])

    def test_an_index_inside_the_band_demotes_at_once(self) -> None:
        self.run_day(0)
        got = self.run_day(1, 'flat', 1.10)
        self.assertEqual((got['verdict'], got['hysteresis']['promoted_since']), ('flat', None))
        self.assertEqual(got['hysteresis']['change'], 'demoted: the index is inside the band')

    def test_a_passing_run_resets_the_streak(self) -> None:
        self.run_day(0)
        self.run_day(1, 'collecting', 1.4)
        self.run_day(2, 'collecting', 1.4)
        got = self.run_day(3)
        self.assertEqual((got['verdict'], got['hysteresis']['fail_streak'], got['hysteresis']['change']), ('promoted', 0, 'kept'))
        for n in (4, 5):
            self.assertEqual(self.run_day(n, 'collecting', 1.4)['verdict'], 'promoted')           # a new count of 2 keeps it
        self.assertEqual(self.run_day(6, 'collecting', 1.4)['verdict'], 'collecting')

    def test_a_second_run_on_the_same_day_does_not_advance_the_count(self) -> None:
        self.run_day(0)
        first = self.run_day(1, 'collecting', 1.4, hour=1)
        again = self.run_day(1, 'collecting', 1.4, hour=9)
        self.assertEqual(first['hysteresis'], again['hysteresis'])
        self.assertEqual(again['hysteresis']['fail_streak'], 1)
        passed = self.run_day(1, hour=20)                                                        # the day's last run decides it
        self.assertEqual(passed['hysteresis']['fail_streak'], 0)
        self.assertEqual(self.run_day(2, 'collecting', 1.4)['hysteresis']['fail_streak'], 1)

    def test_crossing_to_the_other_mode(self) -> None:
        self.run_day(0)
        got = self.run_day(1, 'collecting', 0.6)
        self.assertEqual((got['verdict'], got['hysteresis']['change']), ('collecting', 'demoted: the index crossed to the other mode'))
        got = self.run_day(2, 'promoted', 0.6)
        self.assertEqual((got['verdict'], got['hysteresis']['mode']), ('promoted', 'eco'))

    def test_an_unreadable_or_other_version_file_means_nothing_promoted(self) -> None:
        Path(self.path).write_text('{not json')
        self.assertIsNone(self.mod.hypothesis_read(self.path))
        Path(self.path).write_text(json.dumps({'v': 1, 'candidates': [{'id': 'pub-wkday-13-19', 'hysteresis': {
            'promoted_since': '2026-11-01', 'mode': 'peak', 'fail_streak': 0, 'day': '2026-11-01'}}]}))
        self.assertIsNone(self.mod.hypothesis_read(self.path))
        self.assertEqual(self.run_day(0, 'collecting', 1.4)['verdict'], 'collecting')
        self.assertEqual(self.mod.hyp_clean({'promoted_since': '2026-11-01', 'mode': 'normal'}), self.mod.HYP_NOT_PROMOTED)

    def test_the_input_states_are_not_changed(self) -> None:
        self.run_day(0)
        previous = self.mod.hypothesis_read(self.path)
        copy = json.loads(json.dumps(previous))
        state = json.loads(json.dumps(self.passing))
        before = json.loads(json.dumps(state))
        self.mod.hyp_hysteresis(state, previous)
        self.assertEqual((state, previous), (before, copy))


class RenormalisationTest(ModuleCase):
    """Owner decision 2026-11-27: the promoted speeds of the profile are relative to the all-hours average, so the forecast of
    the status line (sum of L2[i] x L4[i] / 100) over a week of load equals the flat one."""
    ECO = 'pub-wkday-00-08'

    def load(self, share: float) -> list:
        """A load per hour of the week (U) in which the slots of the eco window hold `share` of the total."""
        window = self.mod.HypWindow(WEEKDAYS, ((0, 8),))
        inside = [slot for slot in range(168) if self.mod.hyp_inside(window, slot // 24, slot % 24)]
        per_in, per_out = share / len(inside), (1 - share) / (168 - len(inside))
        return [per_in if slot in inside else per_out for slot in range(168)]

    def forecast(self, text: str, scale: float = 400.0) -> tuple:
        """(the week's expected use with the profile's L4, with every speed 100) the way calc_bo adds it up: integer
        L2[i] * S[i] / 100 per hour, L2 = the load x scale x 1000 as the analyzer writes it."""
        lines = text.split('\n')
        l2, l4 = [int(x) for x in lines[1].split()], [int(x) for x in lines[3].split()]
        return sum(a * b // 100 for a, b in zip(l2, l4)), sum(l2)

    def test_an_eco_window_at_0_8_with_20_percent_of_the_load_keeps_the_forecast(self) -> None:
        load = self.load(0.2)
        promotion = self.mod.Promotion(self.ECO, self.mod.HypWindow(WEEKDAYS, ((0, 8),)), 0.8, 'eco')
        self.assertAlmostEqual(self.mod.profile_norm([promotion], load), 0.96)                 # 0.2 x 0.8 + 0.8 x 1
        line2 = ' '.join(str(int(round(x * 400 * 1000))) for x in load)
        text = self.mod.profile_text(line2, '5000', 7, 0.1, 14.0, [promotion], load)
        with_modes, flat = self.forecast(text)
        self.assertLessEqual(abs(with_modes - flat) / flat, 0.005, (with_modes, flat))
        raw, _ = self.forecast(self.mod.profile_text(line2, '5000', 7, 0.1, 14.0, [promotion]))   # not renormalised: ~4 % low
        self.assertAlmostEqual(raw / flat, 0.96, delta=0.005)
        lines = text.split('\n')
        self.assertEqual(lines[2], '83 - -')                                                    # 0.8 / 0.96
        l4, l8 = lines[3].split(), lines[7].split()
        self.assertEqual({l4[s] for s in range(168) if lines[4][s] == '0'}, {'83'})
        self.assertEqual({l8[s] for s in range(168) if lines[4][s] == '0'}, {'83'})
        self.assertEqual({l4[s] for s in range(168) if lines[4][s] == '1'}, {'104'})            # 1 / 0.96: the control hours
        self.assertEqual({l8[s] for s in range(168) if lines[4][s] == '1'}, {'0'})

    def test_hypothesis_json_keeps_the_gate_index_and_adds_the_profile_index(self) -> None:
        state = self.mod.hypothesis_state(self.series(SPAN, scaled((0, 8), WEEKDAYS, 0.6)), 1000)
        got = self.mod.hyp_profile_index(state, self.load(0.2))
        c = {c['id']: c for c in got['candidates']}
        index = c[self.ECO]['index']['value']
        norm = 0.2 * index + 0.8
        self.assertAlmostEqual(got['profile_norm']['mean_index'], norm, places=3)
        self.assertAlmostEqual(c[self.ECO]['profile_index'], index / norm, places=3)
        self.assertEqual(c[self.ECO]['mode'], 'eco')                                            # the name from the gate index
        self.assertIsNone(c['pub-wkday-13-19']['profile_index'])                                # not promoted
        self.assertEqual(state['candidates'][2]['index']['value'], index)                       # the input is unchanged

    def test_no_promotion_or_no_load_is_the_identity(self) -> None:
        self.assertEqual(self.mod.profile_norm([], self.load(0.2)), 1.0)
        promotion = self.mod.Promotion(self.ECO, self.mod.HypWindow(WEEKDAYS, ((0, 8),)), 0.8, 'eco')
        self.assertEqual(self.mod.profile_norm([promotion], None), 1.0)
        self.assertEqual(self.mod.profile_norm([promotion], [0.0] * 168), 1.0)
        flat = self.mod.profile_text('L2', '5000', 7, 0.1, 14.0, [], self.load(0.2)).split('\n')
        self.assertEqual(flat[3], ' '.join(['100'] * 168))


def history_text(rows) -> str:
    return ''.join('%d %d %d %d %d\n' % r for r in rows)


class SegmentCellTest(ModuleCase):
    T0 = FIRST_DAY * DAY + 10 * 3600          # a Monday 10:00 UTC
    R5 = T0 + 5 * 3600
    RWE = T0 + 5 * DAY

    def rows(self, steps):
        """History rows every 10 min from T0, 5h and wk levels from `steps` (x100 each)."""
        text = history_text((self.T0 + i * 600, wk, five, self.RWE, self.R5) for i, (wk, five) in enumerate(steps))
        return [r for _, r in self.mod.classify_history(text.encode())]

    def buckets(self, t1, t2, read=0.0, other=1.0):
        """sonnet (high effort) cache-read $ and other $ in every 5-min bucket of [t1, t2)."""
        i = (self.mod.UNIT_REFERENCE * 2) * 2
        out = {}
        for b in range(t1 // 300, t2 // 300):
            v = [0.0] * self.mod.UNIT_FEATURES
            v[i], v[i + 1] = read, other
            out[b] = v
        return out

    def test_points_are_spread_over_the_hours_of_a_segment_by_cost(self) -> None:
        rows = self.rows([(100, 100), (100, 200), (100, 200), (100, 200), (100, 200), (100, 200), (100, 200), (100, 200), (100, 400)])
        buckets = self.buckets(self.T0, self.T0 + 2 * 3600)                                       # a step at +10 min, the next at +80 min
        cells = self.mod.hyp_segment_cells(rows, buckets, self.mod.PLAIN_USD, '5h')
        hour = self.T0 // 3600
        self.assertEqual(sorted(cells), [(FIRST_DAY, 10), (FIRST_DAY, 11)])
        self.assertAlmostEqual(cells[(FIRST_DAY, 10)][1], 10.0)                                   # 10:10-11:00 = 10 buckets of $1
        self.assertAlmostEqual(cells[(FIRST_DAY, 11)][1], 4.0)                                    # 11:00-11:20
        self.assertAlmostEqual(cells[(FIRST_DAY, 10)][0], 2.0 * 10 / 14)
        self.assertAlmostEqual(cells[(FIRST_DAY, 11)][0], 2.0 * 4 / 14)
        self.assertEqual(hour % 24, 10)

    def test_the_cost_is_in_the_given_unit(self) -> None:
        rows = self.rows([(100, 100), (100, 200), (100, 200), (100, 300)])
        buckets = self.buckets(self.T0, self.T0 + 3600, read=10.0, other=1.0)
        usd = self.mod.hyp_segment_cells(rows, buckets, self.mod.PLAIN_USD, '5h')
        u = self.mod.hyp_segment_cells(rows, buckets, self.mod.Unit(0.1, (1.0,) * 4, 'U'), '5h')
        self.assertAlmostEqual(sum(c[1] for c in usd.values()), 4 * 11.0)                        # 4 buckets of $10 read + $1 other
        self.assertAlmostEqual(sum(c[1] for c in u.values()), 4 * 2.0)                           # alpha 0.1: 1 + 1
        self.assertAlmostEqual(sum(c[0] for c in u.values()), 1.0)

    def test_excluded_spans_and_the_cap_drop_segments(self) -> None:
        rows = self.rows([(100, 100), (100, 200), (100, 300), (100, 400)])
        buckets = self.buckets(self.T0, self.T0 + 3600)
        self.assertEqual(len(self.mod.hyp_segment_cells(rows, buckets, self.mod.PLAIN_USD, '5h')), 1)
        self.assertEqual(dict(self.mod.hyp_segment_cells(rows, buckets, self.mod.PLAIN_USD, '5h', [(self.T0 + 900, self.T0 + 1500)])), {})
        capped = self.rows([(100, 9800), (100, 9900), (100, 10000)])
        self.assertEqual(dict(self.mod.hyp_segment_cells(capped, buckets, self.mod.PLAIN_USD, '5h')), {})

    def test_hyp_data_holds_both_limits(self) -> None:
        rows = self.rows([(100, 100), (200, 200), (300, 300), (400, 400)])
        data = self.mod.hyp_data(rows, self.buckets(self.T0, self.T0 + 3600), self.mod.PLAIN_USD)
        self.assertEqual(set(data.cells), {'5h', 'wk'})
        self.assertAlmostEqual(sum(c[0] for c in data.cells['wk'].values()), 2.0)
        self.assertEqual(data.unit, self.mod.PLAIN_USD)


class WriteTest(ModuleCase):
    def test_hypothesis_json_is_written_atomically(self) -> None:
        target = self.state / 'hypothesis.json'
        state = self.mod.hypothesis_state(self.series(8), 1000)
        with mock.patch.object(self.mod.os, 'replace', wraps=os.replace) as replace:
            self.mod.hypothesis_write(state, str(target))
        replace.assert_called_once()
        self.assertEqual(replace.call_args.args[1], str(target))                                 # a temp file renamed over the target
        self.assertNotEqual(replace.call_args.args[0], str(target))
        self.assertEqual(sorted(p.name for p in self.state.iterdir()), ['hypothesis.json'])      # no temp file left behind
        self.assertEqual(json.loads(target.read_text()), state)

    def test_the_default_path_is_the_account_state_dir(self) -> None:
        self.assertEqual(self.mod.HYPOTHESIS, str(self.state / 'hypothesis.json'))


class EndToEndTest(unittest.TestCase):
    """The analyzer as a subprocess in a fake HOME with the synthetic axes of tests/burn_table_test.py."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.burn = load_module(HERE / 'burn_table_test.py', 'burn_table_test_for_hypothesis')

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix='hsl-hyp-e2e-'))
        self.home = self.tmp / 'home'
        self.state = self.home / '.local/state/harness-status-line/api.anthropic.com'
        self.state.mkdir(parents=True)
        (self.home / '.claude/projects').mkdir(parents=True)                                     # the account exists, without transcripts
        history, tokens = self.burn.build_axes()
        (self.state / 'history').write_text(history)
        (self.state / 'tokens').write_text(tokens)

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_analyzer(self, *args: str) -> str:
        env = {k: v for k, v in os.environ.items() if k not in ('HSL_HOME', 'CLAUDE_CONFIG_DIR')}
        env.update(HOME=str(self.home), TZ='UTC')
        return subprocess.run([sys.executable, '-I', str(ANALYZER), *args], env=env, capture_output=True, text=True, timeout=900, check=True).stdout

    def test_the_report_is_read_only_and_shows_5h_with_wk_alongside(self) -> None:
        before = self.burn.tree(self.home)
        text = self.run_analyzer('--hypothesis')
        self.run_analyzer('--hypothesis', '--account', 'api.anthropic.com')
        self.assertEqual(self.burn.tree(self.home), before)                                      # nothing written, hypothesis.json included
        self.assertFalse((self.state / 'hypothesis.json').exists())
        self.assertIn('hypotheses on the 5h limit in $ (plain $ (U not accepted))', text)
        for name in ('pub-wkday-13-19', 'pub-weekend', 'pub-wkday-00-08'):
            self.assertRegex(text, r'%s +expect \w+ +5h idx [\d.-]+ +CI \S+ +wk idx' % name)
        self.assertIn('have/need: days in ', text)
        self.assertIn('CI half-width ', text)
        self.assertIn('permutation: whole-day relabelling on the hours 08-13,19-24 UTC', text)
        self.assertNotIn('permutation not evaluated', text)

    def test_the_reports_never_advance_the_hysteresis(self) -> None:
        """A held promotion in hypothesis.json: --hypothesis and --burn show the step they would take (here the index is inside
        the band: demoted) but write nothing; the daily run writes it, and a second run the same day gives the same state."""
        planted = {'v': 2, 'candidates': [{'id': 'pub-wkday-13-19', 'hysteresis': {
            'promoted_since': '2000-01-01', 'mode': 'peak', 'fail_streak': 1, 'day': '2000-01-02'}}]}   # days long past
        (self.state / 'hypothesis.json').write_text(json.dumps(planted))
        before = self.burn.tree(self.home)
        text = self.run_analyzer('--hypothesis')
        self.assertIn('demoted: the index is inside the band', text)
        self.run_analyzer('--burn')
        self.assertEqual(self.burn.tree(self.home), before)
        self.run_analyzer()
        first = json.loads((self.state / 'hypothesis.json').read_text())
        self.run_analyzer()
        second = json.loads((self.state / 'hypothesis.json').read_text())
        strip = lambda state: [c['hysteresis'] for c in state['candidates']]
        self.assertEqual(strip(first), strip(second))
        self.assertEqual(first['candidates'][0]['hysteresis']['promoted_since'], None)
        self.assertEqual(first['candidates'][0]['hysteresis']['before']['promoted_since'], '2000-01-01')

    def test_the_daily_run_writes_v2_over_a_v1_file(self) -> None:
        v1 = {'v': 1, 'limit': 'wk', 'candidates': [{'id': 'pub-wkday-13-19', 'verdict': 'promoted', 'counters': {'x': {'have': 9, 'need': 1}}}]}
        (self.state / 'hypothesis.json').write_text(json.dumps(v1))
        self.run_analyzer()
        state = json.loads((self.state / 'hypothesis.json').read_text())
        self.assertEqual((state['v'], state['limit'], state['unit']['name']), (2, '5h', '$'))    # one model, no cache reads: U not accepted
        self.assertEqual(len(state['candidates']), 3)
        self.assertNotIn('x', state['candidates'][0]['counters'])                                # nothing merged from v1
        self.assertTrue(all(c['verdict'] != 'promoted' for c in state['candidates']))
        lines = (self.state / 'profile').read_text().splitlines()
        self.assertEqual((len(lines), lines[5]), (8, 'flat'))                                     # nothing promoted: the flat profile
        summary = json.loads((self.state / 'profile.json').read_text())
        self.assertEqual((summary['burn_factors']['shape'], summary['burn_factors']['promoted']), ('flat', []))
        self.assertEqual([p.name for p in self.state.iterdir() if '.tmp' in p.name or p.name.endswith(str(os.getpid()))], [])


if __name__ == '__main__':
    unittest.main()
