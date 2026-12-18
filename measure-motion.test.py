"""Synthetic, offline tests. No project footage or credentials."""
import copy
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import numpy as np


SCRIPT = Path(__file__).with_name('measure-motion.py').resolve()
lib = runpy.run_path(str(SCRIPT))
H, W = 416, 240


def smooth(a, rounds):
    a = a.astype(np.float32)
    for _ in range(rounds):
        for axis in (0, 1):
            a = (2*a+np.roll(a, 1, axis)+np.roll(a, -1, axis))/4
    return a


def texture(seed=31):
    raw = np.random.default_rng(seed).normal(125, 90, (H, W))
    return np.clip(smooth(raw, 2), 0, 255).astype(np.uint8)


def zoom(a, scale):
    # Inverse sampling by a known similarity, independent of the motion estimator.
    y, x = [np.clip((np.arange(n)-n/2)/scale+n/2, 0, n-1.01) for n in (H, W)]
    i, j = y.astype(int), x.astype(int)
    rows = a[i]*(i+1-y)[:, None]+a[i+1]*(y-i)[:, None]
    return (rows[:, j]*(j+1-x)+rows[:, j+1]*(x-j)).astype(np.uint8)


def motion(mode='hold', direction='none', **kwargs):
    return dict(mode=mode, direction=direction, beats=[dict(phase='move', frames=[0, 48])], **kwargs)


def clip(root, index, plan=None):
    shot = f'S{index:02d}'
    return dict(file=str(root/(shot+'.mp4')), sha256='0'*64, seconds=2, shotId=shot,
                motion=plan or motion())


def media(root, index, source, plan=None, fps=24, size='480:832'):
    item = clip(root, index, plan)
    path = Path(item['file'])
    frames = np.stack(list(source))
    subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-f', 'rawvideo', '-pix_fmt', 'gray',
                    '-s', f'{W}x{H}', '-r', str(fps), '-i', '-', '-f', 'lavfi', '-i',
                    'sine=frequency=440:duration=2', '-vf', 'scale='+size+':flags=neighbor,setsar=1',
                    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '13', '-pix_fmt', 'yuv420p',
                    '-c:a', 'aac', path], input=frames.tobytes(), check=True, timeout=30)
    path.chmod(0o600)
    item['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
    return item


def spec(items):
    return dict(schema='edit-mini/measure-v1', clips=items)


def invoke(path):
    return subprocess.run([sys.executable, '-B', SCRIPT, path], capture_output=True, timeout=90)


class Measurement(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()/'仅合成 示例 #1'
        self.root.mkdir(mode=0o700)
        self.spec = self.root/'spec.json'

    def save(self, items):
        self.spec.write_text(json.dumps(spec(items), ensure_ascii=False))
        self.spec.chmod(0o600)

    def measure(self, *items):
        self.save(items)
        before = {p.name: p.stat().st_mtime_ns for p in self.root.iterdir()}
        p = invoke(self.spec)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stderr, b'')
        self.assertEqual(before, {p.name: p.stat().st_mtime_ns for p in self.root.iterdir()})
        data = json.loads(p.stdout)
        self.assertEqual(data['schema'], 'edit-mini/measurement-v1')
        self.assertEqual(data['fps'], 24)
        self.assertNotIn(str(self.root).encode(), p.stdout)
        self.assertEqual([s['sha256'] for s in data['shots']], [i['sha256'] for i in items])
        return data

    def reject(self, *items):
        if items:
            self.save(items)
        p = invoke(self.spec)
        self.assertNotEqual(p.returncode, 0)
        self.assertEqual(p.stdout, b'')
        self.assertNotIn(str(self.root).encode(), p.stderr)
        self.assertNotIn(b'Traceback', p.stderr)

    def test_translation_sign_phase_and_neighbor(self):
        base = texture()
        plan = motion('pan', 'right')
        plan['beats'] = [dict(phase='prepare', frames=[0, 12]), dict(phase='move', frames=[12, 36]),
                         dict(phase='settle', frames=[36, 48])]
        a = media(self.root, 1, (np.roll(base, -min(max(i-12, 0), 23), 1) for i in range(49)), plan)
        b = media(self.root, 2, (np.roll(base, i, 0) for i in range(48)), motion('tilt', 'down'))
        data = self.measure(a, b)
        first, second = data['shots']
        self.assertEqual(first['sourceFrames'], 49)
        self.assertEqual(first['intervals'][-1]['pair'][-1], 47)
        self.assertEqual(first['status'], 'CONSISTENT', first['reasons'])
        self.assertAlmostEqual(first['background']['dx'], -46, delta=2)
        self.assertEqual([b['background']['observed'] for b in first['beats']], ['none', 'right', 'none'])
        self.assertEqual(second['status'], 'DEVIATION')
        self.assertEqual(second['background']['observed'], 'up')
        self.assertAlmostEqual(second['background']['dy'], 94, delta=2)
        self.assertEqual(len(data['cuts']), 1)
        cut = data['cuts'][0]
        self.assertEqual([cut['from'], cut['to']], ['S01', 'S02'])
        self.assertEqual([cut['end']['frame'], cut['start']['frame']], [47, 0])
        self.assertEqual(cut['continuity'], 'UNVERIFIED')
        # Same pixels, shift a beat boundary so that the move leaks into settle.
        plan['beats'][1]['frames'][1] = 24
        plan['beats'][2]['frames'][0] = 24
        bad = self.measure(a)['shots'][0]
        self.assertIn('settle_DEVIATION', bad['reasons'])

    def test_push_and_pull(self):
        base = texture()
        items = [media(self.root, j, (zoom(base, 1+change*i/47) for i in range(48)), plan)
                 for j, (change, plan) in enumerate([(.12, motion('push', 'in')),
                                                      (-.1, motion('pull', 'out'))], 1)]
        for shot, scale in zip(self.measure(*items)['shots'], (1.12, .90)):
            self.assertEqual(shot['status'], 'CONSISTENT', shot['background'])
            self.assertAlmostEqual(shot['background']['scale'], scale, delta=.02)

    def test_unstructured_focus_needs_a_real_target_check(self):
        plan = motion(risks=['CHECK_FOCUS_TIMING'])
        shot = self.measure(media(self.root, 1, [texture()]*48, plan))['shots'][0]
        self.assertEqual(shot['status'], 'UNVERIFIED')
        self.assertIn('CHECK_FOCUS_TARGETS', shot['reasons'])

    def test_independent_subject(self):
        base, moving = texture(), texture(88)
        def subject(i):
            a = base.copy()
            a[140:276, 55+i:135+i] = moving[140:276, :80]
            return a
        item = media(self.root, 1, map(subject, range(48)))
        shot = self.measure(item)['shots'][0]
        self.assertEqual(shot['background']['observed'], 'none')
        self.assertEqual(shot['subject']['direction'], 'right', shot['subject'])
        self.assertGreater(shot['subject']['relativeSum'][0], 35)
        item['motion']['subjectDirection'] = 'left'
        shot = self.measure(item)['shots'][0]
        self.assertEqual(shot['status'], 'UNVERIFIED')
        self.assertIn('CHECK_SUBJECT_DIRECTION', shot['reasons'])

    def test_focus_proxy_with_fixed_background(self):
        sharp = texture()
        soft = smooth(sharp, 28)
        def rack(i):
            a = sharp.copy()
            y = slice(H//3, 2*H//3)
            for j, r in [(0, i/47), (2, 1-i/47)]:
                x = slice(j*W//3, (j+1)*W//3)
                a[y, x] = sharp[y, x]*(1-r)+soft[y, x]*r
            return a
        plan = motion(focus={'from': '近物', 'to': '远物'})
        shot = self.measure(media(self.root, 1, map(rack, range(48)), plan))['shots'][0]
        self.assertEqual(shot['status'], 'UNVERIFIED')
        self.assertEqual(shot['background']['observed'], 'none')
        cross = shot['focus']['crossover']
        self.assertIsNotNone(cross, shot['focus'])
        self.assertEqual([cross['fromCell'], cross['toCell']], [3, 5])
        self.assertTrue(18 <= cross['frame'] <= 30)
        self.assertEqual(shot['focus']['targetIdentity'], 'UNVERIFIED')

    def test_low_texture_occlusion_missing_tail_or_orbit(self):
        flat = np.zeros((H, W), dtype=np.uint8)
        base = texture()
        items = [media(self.root, 1, [flat]*48),
                 media(self.root, 2, [base]*12+[flat]*24+[base]*12),
                 media(self.root, 3, [base]*47),
                 media(self.root, 4, [base]*48, motion('orbit', 'left'), size='480:864')]
        shots = self.measure(*items)['shots']
        self.assertTrue(all(s['status'] == 'UNVERIFIED' and s['confidence'] == 'low' for s in shots))
        self.assertEqual(shots[0]['background']['valid'], 0)
        self.assertEqual(shots[0]['subject']['readability']['samples'][0]['clipped'], 1)
        self.assertNotIn('dx', shots[1]['background'])
        self.assertEqual(shots[2]['endpoints'][-1]['frame'], 46)
        self.assertEqual(shots[3]['height'], 864)

    def test_pan_that_returns_and_unsupported_axes(self):
        base = texture()
        out_and_back = (np.roll(base, min(f, 47-f), axis=1) for f in range(48))
        shot = self.measure(media(self.root, 1, out_and_back))['shots'][0]
        self.assertAlmostEqual(shot['background']['dx'], 0, delta=1)
        self.assertGreater(shot['background']['travel'], 60)
        self.assertIn('HOLD_DRIFT', shot['reasons'])
        self.assertEqual(shot['status'], 'DEVIATION')
        static = dict(pair=[0, 47], background=dict(dx=0, dy=0, scale=1, roll=0), subject=None)
        for mode in ('slide', 'follow', 'orbit', 'custom', 'pan', 'tilt'):
            plan = motion(mode, 'unknown')
            beat = lib['beat_result'](plan['beats'][0], [static], plan)
            self.assertEqual(beat['status'], 'UNVERIFIED')

    def test_permission_identity_and_concurrent_read(self):
        item = media(self.root, 1, [texture()]*48)
        self.save([item])
        with ThreadPoolExecutor(2) as pool:
            p, q = list(pool.map(invoke, [self.spec]*2))
        self.assertEqual((p.returncode, q.returncode), (0, 0))
        self.assertEqual(p.stdout, q.stdout)
        self.spec.chmod(0o644)
        self.reject()
        self.spec.chmod(0o600)
        self.root.chmod(0o755)
        self.reject()
        self.root.chmod(0o700)
        source = Path(item['file'])
        source.chmod(0o640)
        self.reject()
        source.chmod(0o600)
        other = self.root/'other.mp4'
        source.rename(other)
        source.symlink_to(other)
        self.reject()
        source.unlink()
        os.link(other, source)
        self.reject()
        other.unlink()
        self.reject(dict(item, sha256='a'*64))
        self.reject(dict(item, file='https://example.invalid/S01.mp4'))
        self.reject(dict(item, file=str(self.root/'..'/'S01.mp4')))

    def test_invalid_media_and_timeout(self):
        bad = self.root/'S01.mp4'
        bad.write_bytes(b'non-video')
        bad.chmod(0o600)
        self.reject(dict(clip(self.root, 1), sha256=hashlib.sha256(bad.read_bytes()).hexdigest()))
        bad.unlink()
        for count, fps, size in ((48, 25, '480:854'), (50, 24, '480:832'), (48, 24, '480:800')):
            item = media(self.root, 1, [texture()]*count, fps=fps, size=size)
            self.reject(item)
            bad.unlink()
        with self.spec.open('rb') as stream, patch('subprocess.run',
                side_effect=subprocess.TimeoutExpired('ffprobe', 60)):
            with self.assertRaises(subprocess.TimeoutExpired):
                lib['tool'](stream, 'ffprobe')

    def test_boundaries_and_invalid_plan(self):
        items = [clip(self.root, i) for i in range(1, 91)]
        validate = lib['validate']
        self.assertEqual(len(validate(spec(items))), 90)
        one = items[0]
        long = dict(one, seconds=45, motion=dict(motion(), beats=[dict(phase='move', frames=[0, 1080])]))
        self.assertEqual(validate(spec([long])), [long])
        cases = [[], items+[one], [one, one], [dict(one, seconds=True)], [dict(one, seconds=46)],
                 [long, *items[1:]], [dict(one, motion=dict(motion(), startFrame=2))],
                 [dict(one, motion=dict(motion(), startFrame=False))], [dict(one, motion=motion('push','left'))],
                 [dict(one, motion=dict(motion(), focus={}))], [dict(one, motion=motion('malformed'))]]
        for beats in ([], [(-1, 48)], [(0, 49)], [(0, 47)], [(0, 30), (29, 48)],
                      [(0, 30), (31, 48)], [(0, 30), (30, 48)], [(0, False)]):
            bad = copy.deepcopy(one)
            bad['motion']['beats'] = [dict(phase='move', frames=list(pair)) for pair in beats]
            cases.append([bad])
        for case in cases:
            with self.assertRaises(lib['Invalid']):
                validate(spec(case))
        self.spec.write_text('{"schema":1,"schema":"edit-mini/measure-v1"}')
        self.spec.chmod(0o600)
        self.reject()


if __name__ == '__main__':
    unittest.main(verbosity=2)
