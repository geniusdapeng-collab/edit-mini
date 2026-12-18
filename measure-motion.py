"""Read-only local measurements. See MEASURE.md for assumptions and JSON semantics."""
import hashlib
import json
import math
import os
import re
import stat
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path

try:
    import numpy as np
except ImportError:
    sys.exit('NumPy unavailable')


FPS = 24
DIRECTIONS = ('left', 'right', 'up', 'down', 'none', 'unknown')
LATERAL = ('left', 'right', 'unknown')
MODES = {'hold': ('none',), 'push': ('in',), 'pull': ('out',), 'tilt': ('up', 'down', 'unknown'),
         'pan': LATERAL, 'slide': LATERAL, 'follow': LATERAL, 'orbit': LATERAL, 'custom': ('unknown',)}
STEP = 6
# Track on a half-size grid. All reported displacements use source pixels.
PATCH_X, PATCH_Y = (x.astype(np.float32).ravel()[None] for x in
                    np.meshgrid(np.arange(-4, 5), np.arange(-4, 5)))


class Invalid(ValueError):
    """Only fixed, non-sensitive diagnostics leave the process."""


def check(ok, message):
    if not ok:
        raise Invalid(message)


def unique_object(items):
    record = dict(items)
    check(len(record) == len(items), 'duplicate key')
    return record


@contextmanager
def private_file(path, limit):
    path = Path(path)
    check(path.is_absolute() and path.resolve(strict=True) == path, 'noncanonical path')
    parent = os.open(path.parent, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
    try:
        s = os.fstat(parent)
        check(s.st_uid == os.getuid() and not s.st_mode & 0o077, 'private directory required')
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        with os.fdopen(fd, 'rb') as stream:
            s = os.fstat(fd)
            check(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
                  and not s.st_mode & 0o077 and 0 < s.st_size <= limit, 'invalid private file')
            yield stream
            end = os.lstat(path)
            check(os.path.samestat(end, s) and path.resolve(strict=True) == path
                  and end.st_ctime_ns == s.st_ctime_ns and end.st_size == s.st_size, 'input changed')
    finally:
        os.close(parent)


def validate(spec):
    check(isinstance(spec, dict) and spec.get('schema') == 'edit-mini/measure-v1', 'invalid schema')
    clips = spec.get('clips')
    check(isinstance(clips, list) and 1 <= len(clips) <= 90, 'invalid clip count')
    total = 0
    root = None
    for i, clip in enumerate(clips, 1):
        shot = f'S{i:02d}'
        check(isinstance(clip, dict) and clip.get('shotId') == shot, 'invalid shot order')
        path = clip.get('file')
        digest = clip.get('sha256')
        check(isinstance(path, str) and os.path.isabs(path) and os.path.basename(path) == shot+'.mp4'
              and path == os.path.normpath(path), 'invalid source path')
        root = root or os.path.dirname(path)
        check(root == os.path.dirname(path), 'mixed source roots')
        check(isinstance(digest, str) and re.fullmatch('[a-f0-9]{64}', digest), 'invalid digest')
        seconds = clip.get('seconds')
        check(type(seconds) is int and 2 <= seconds <= 45 and total+seconds <= 180, 'invalid duration')
        n = seconds*FPS
        motion = clip.get('motion')
        check(isinstance(motion, dict) and isinstance(motion.get('mode'), str)
              and motion.get('direction') in MODES.get(motion['mode'], ()) and
              motion.get('subjectDirection', 'unknown') in DIRECTIONS, 'invalid motion')
        check(motion.get('shotId', shot) == shot and all(
            type(motion.get(key, value)) is int and motion.get(key, value) == value
            for key, value in [('startFrame', total*FPS), ('frames', n)]), 'plan timing mismatch')
        focus = motion.get('focus')
        check(focus is None or (isinstance(focus, dict) and
              all(isinstance(focus.get(k), str) and focus[k].strip() for k in ('from', 'to'))
              and focus['from'] != focus['to']),
              'invalid focus')
        beats = motion.get('beats')
        check(isinstance(beats, list) and 1 <= len(beats) <= 3, 'invalid beat count')
        cursor, phases = 0, []
        for beat in beats:
            check(isinstance(beat, dict), 'invalid beat')
            edge = beat.get('frames')
            check(isinstance(edge, list) and len(edge) == 2 and all(type(f) is int for f in edge)
                  and edge[0] == cursor and cursor < edge[1] <= n, 'invalid beat window')
            cursor = edge[1]
            phases.append(beat.get('phase'))
        check(cursor == n and phases in (['move'], ['prepare', 'move'], ['move', 'settle'],
                                        ['prepare', 'move', 'settle']), 'invalid phase sequence')
        total += seconds
    return clips


def digest(stream):
    stream.seek(0)
    h = hashlib.sha256()
    for block in iter(lambda: stream.read(1024*1024), b''):
        h.update(block)
    return h.hexdigest()


def tool(stream, name, *args):
    # Pass the same already-checked descriptor to both tools. No shell, inherited
    # credentials, URL input, external MOV track references or diagnostic files.
    fd = stream.fileno()
    os.lseek(fd, 0, os.SEEK_SET)
    cmd = [name, '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov',
           '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', f'/dev/fd/{fd}']
    result = subprocess.run([*cmd, *args], pass_fds=(fd,), capture_output=True, timeout=60,
                            env={'PATH': os.environ['PATH']}, stdin=subprocess.DEVNULL)
    check(result.returncode == 0 and not result.stderr, name+' rejected source')
    return result.stdout


def decode(clip):
    n = clip['seconds']*FPS
    with private_file(clip['file'], 256*1024*1024) as stream:
        check(digest(stream) == clip['sha256'], 'source digest mismatch')
        data = json.loads(tool(stream, 'ffprobe', '-select_streams', 'v', '-show_entries',
                               'stream=width,height,avg_frame_rate,duration,nb_frames,sample_aspect_ratio'
                               ':stream_side_data=rotation', '-of', 'json'))
        check(len(data['streams']) == 1, 'expected one video track')
        v = data['streams'][0]
        h, count = v['height'], int(v['nb_frames'])
        check(v['width'] == 480 and 832 <= h <= 864 and h % 2 == 0 and v['avg_frame_rate'] == '24/1'
              and v.get('sample_aspect_ratio', '1:1') == '1:1'
              and not any(side.get('rotation') for side in v.get('side_data_list', []))
              and abs(count-n) <= 1 and abs(float(v['duration'])-count/FPS) < .001, 'invalid video')
        packets = json.loads(tool(stream, 'ffprobe', '-select_streams', 'v:0', '-show_entries',
                                  'packet=pts_time', '-read_intervals', f'%+#{count+1}', '-of', 'json'))
        pts = sorted(float(row['pts_time']) for row in packets['packets'])
        check(len(pts) == count and abs(pts[0]) <= 1/FPS+.001 and
              all(abs(t-pts[0]-i/FPS) < .001 for i, t in enumerate(pts)), 'irregular frame times')
        pixels = tool(stream, 'ffmpeg', '-nostdin', '-xerror', '-map', '0:v:0', '-an', '-sn', '-dn',
                      '-vf', f'scale=240:{h//2}:flags=area', '-pix_fmt', 'gray', '-fps_mode', 'passthrough',
                      '-frames:v', str(count+1), '-f', 'rawvideo', '-')
        check(len(pixels) == count*240*(h//2), 'decoded frame count mismatch')
        check(digest(stream) == clip['sha256'], 'source changed')
    return np.frombuffer(pixels, np.uint8).reshape(count, h//2, 240)[:n], count


def boxsum(field, r):
    h = np.pad(field, ((r+1, r), (r+1, r))).cumsum(0, dtype=np.float64).cumsum(1)
    d = 2*r+1
    return h[d:, d:] + h[:-d, :-d] - h[d:, :-d] - h[:-d, d:]


def corners(grey):
    """One Shi-Tomasi corner per 19x19 bin; reject flat and aperture-only bins."""
    dy, dx = np.gradient(grey)
    xx, yy, xy = [boxsum(t, 4)/81 for t in (dx*dx, dy*dy, dx*dy)]
    strength = .5 * (xx+yy - np.sqrt((xx-yy)**2 + 4*xy*xy))
    side = 19
    height, width = grey.shape
    u, v = height//side, width//side
    bins = strength[:u*side, :v*side].reshape(u, side, v, side)
    peaks = bins.transpose(0, 2, 1, 3).reshape(u, v, -1).argmax(axis=2)
    y, x = np.mgrid[:u, :v]
    y = y*side + peaks//side
    x = x*side + peaks % side
    good = (strength[y, x] > 6) & (x >= 10) & (x < width-10) & (y >= 10) & (y < height-10)
    return np.column_stack([x[good], y[good]]).astype(np.float32)


def pyramid(grey):
    levels = [grey]
    for _ in range(3):
        a = np.pad(levels[-1], 1, mode='reflect')
        b = (a[:, :-2]+2*a[:, 1:-1]+a[:, 2:])*.25
        levels.append(((b[:-2]+2*b[1:-1]+b[2:])*.25)[::2, ::2])
    return levels


def sample(image, points):
    """Bilinear interpolation in 9 x 9 windows about subpixel points."""
    x = np.clip(points[:, 0:1] + PATCH_X, 0, image.shape[1]-1.01)
    y = np.clip(points[:, 1:2] + PATCH_Y, 0, image.shape[0]-1.01)
    ix, iy = x.astype('i'), y.astype('i')
    dx, dy = x-ix, y-iy
    a = image[iy, ix]*(1-dx) + image[iy, ix+1]*dx
    b = image[iy+1, ix]*(1-dx) + image[iy+1, ix+1]*dx
    return a*(1-dy) + b*dy


def track(levels_a, levels_b, points):
    """Coarse-to-fine Lucas-Kanade with local mean subtraction."""
    delta = np.zeros_like(points)
    for level in (3, 2, 1, 0):
        first, second = levels_a[level], levels_b[level]
        origins = points/(2**level)
        delta *= 2
        patch = sample(first, origins)
        patch -= patch.mean(axis=1, keepdims=True)
        dy, dx = np.gradient(first)
        x, y = sample(dx, origins), sample(dy, origins)
        x -= x.mean(axis=1, keepdims=True)
        y -= y.mean(axis=1, keepdims=True)
        xx, yy, xy = (np.sum(g, axis=1) for g in (x*x, y*y, x*y))
        det = xx*yy-xy*xy
        valid = det > 2*(xx+yy+1)
        det = np.maximum(det, 1)
        for _ in range(8):
            error = patch - sample(second, origins+delta)
            q, r = (np.sum(error*g, axis=1) for g in (x, y))
            offset = np.column_stack([(q*yy-r*xy)/det, (r*xx-q*xy)/det])
            offset[~valid] = 0
            delta += np.clip(offset, -2, 2)
            if np.percentile(np.linalg.norm(offset, axis=1), 90) < .025:
                break
    return points+delta


def correspondence(a, b):
    old = corners(a)
    if not len(old):
        return old, old
    py_a, py_b = pyramid(a), pyramid(b)
    new = track(py_a, py_b, old)
    inside = ((new >= 6) & (new < np.array(a.shape[::-1])-6)).all(axis=1)
    old, new = old[inside], new[inside]
    if not len(old):
        return old, new
    back = track(py_b, py_a, new)
    good = np.linalg.norm(back-old, axis=1) <= .9
    return old[good], new[good]


def fit(x, y):
    """Robust 2D similarity on peripheral matches, using complex coordinates."""
    n = len(x)
    if n < 12:
        return None
    i, j = np.random.default_rng(937).integers(n, size=(2, 120))
    far = np.abs(x[i]-x[j]) >= 50
    if not far.any():
        return None
    i, j = i[far], j[far]
    z = (y[j]-y[i])/(x[j]-x[i])
    d = y[i]-x[i]*z
    errors = np.abs(z[:, None]*x+d[:, None]-y)
    mask = errors < 1.3
    valid = mask[(mask.sum(1)-np.minimum(errors, 1.3).mean(1)*.1).argmax()]
    for _ in range(3):
        if valid.sum() < max(12, .6*n):
            return None
        a, b = x[valid], y[valid]
        u, v = a-a.mean(), b-b.mean()
        if np.mean(np.abs(u)**2) < 55**2:
            return None
        z = np.vdot(u, v)/np.vdot(u, u)
        d = b.mean()-z*a.mean()
        residual = np.abs(x*z+d-y)
        valid = residual < 1.3
    quadrants = (x.real > 0).astype(int)+2*(x.imag > 0)
    if (valid.sum() < max(12, .6*n) or np.median(residual[valid]) > .7
            or len(set(quadrants[valid])) < 3 or not .8 <= abs(z) <= 1.2):
        return None
    return z, d, int(valid.sum()), float(np.median(residual[valid]))


def direction(x, y, floor):
    if max(abs(x), abs(y)) < floor:
        return 'none'
    if abs(x) > abs(y)*1.35:
        return 'right' if x > 0 else 'left'
    if abs(y) > abs(x)*1.35:
        return 'down' if y > 0 else 'up'
    return 'unknown'


def foreground(residual, screen):
    """A cluster of independently moving tracks. No identity or semantic inference."""
    moving = np.abs(residual) >= 1
    if moving.sum() < 4:
        return None
    candidates = residual[moving]
    agreements = np.abs(candidates[:, None]-candidates) < 1.4
    chosen = agreements[agreements.sum(1).argmax()]
    if chosen.sum() < max(4, .6*len(candidates)):
        return None
    def median(points):
        return [round(float(np.median(a[moving][chosen]))*2, 2) for a in (points.real, points.imag)]
    return dict(points=int(chosen.sum()), relative=median(residual), screen=median(screen))


def interval(video, a, b):
    p, q = correspondence(video[a].astype(np.float32), video[b].astype(np.float32))
    h, w = video.shape[1:]
    def centred(points):
        return (points[:, 0].astype(float)-w/2)+1j*(points[:, 1].astype(float)-h/2)
    x, y = centred(p), centred(q)
    edge = (np.abs(x.real) > w*.3) | (np.abs(x.imag) > h*.3)
    record = dict(pair=[a, b], matches=len(x), peripheral=int(edge.sum()), background=None, subject=None)
    model = fit(x[edge], y[edge])
    if model is None:
        return record
    z, d, count, residual = model
    record['background'] = dict(inliers=count, medianError=round(residual*2, 3),
                                dx=round(float(d.real)*2, 3), dy=round(float(d.imag)*2, 3),
                                scale=round(float(abs(z)), 7), roll=round(float(np.angle(z, deg=True)), 5))
    record['subject'] = foreground((y-z*x-d)[~edge], (y-x)[~edge])
    return record


def background(rows):
    """Do not bridge a missing interval or call a return to origin a still shot."""
    models = [s['background'] for s in rows if s['background']]
    result = dict(total=len(rows), valid=len(models), observed='unknown')
    if not models or len(models) != len(rows):
        return result
    z, d, travel, zoom, roll = 1., 0j, 0., 0., 0.
    for item in models:
        transform = item['scale']*np.exp(1j*np.deg2rad(item['roll']))
        delta = complex(item['dx'], item['dy'])
        d = d*transform+delta
        z *= transform
        travel += abs(delta)
        zoom += abs(math.log(item['scale']))
        roll += abs(item['roll'])
    scale = abs(z)
    result.update(dx=round(float(d.real), 2), dy=round(float(d.imag), 2), scale=round(float(scale), 5),
                  travel=round(travel, 2), logScaleTravel=round(zoom, 4), rollTravel=round(roll, 2))
    if roll > 3:
        return result
    if travel < 9 and zoom < .02 and roll < 1:
        result['observed'] = 'none'
    elif abs(math.log(scale)) > max(.035, zoom*.65) and abs(d) < max(14, abs(scale-1)*240):
        result['observed'] = 'in' if scale > 1 else 'out'
    elif abs(d) > max(12, travel*.65) and abs(math.log(scale)) < .035:
        # A camera pan to the right moves the background to the left.
        result['observed'] = direction(-d.real, -d.imag, 8)
    elif travel > 20 or zoom > .06:
        result['observed'] = 'mixed'
    return result


def subject(rows):
    observations = [s['subject'] for s in rows if s['subject']]
    result = dict(direction='unknown', valid=len(observations), total=len(rows))
    if len(observations) >= 2:
        for k in ('relative', 'screen'):
            values = np.array([item[k] for item in observations])
            x, y = values.sum(axis=0)
            result[k+'Sum'] = [round(float(x), 2), round(float(y), 2)]
            if k == 'screen' and math.hypot(x, y) > np.linalg.norm(values, axis=1).sum()*.7:
                result['direction'] = direction(x, y, 5)
    return result


def sharpness(frame):
    """Row-major 3x3 Laplacian standard deviation, ignoring outer screen margins."""
    a = frame.astype(np.float32)
    lap = 4*a[1:-1, 1:-1]-a[:-2, 1:-1]-a[2:, 1:-1]-a[1:-1, :-2]-a[1:-1, 2:]
    return [round(float(tile.std()), 2) for row in np.array_split(lap[6:-6, 6:-6], 3)
            for tile in np.array_split(row, 3, axis=1)]


def readability(video, ticks):
    # Expose low-detail, dark and washed-out areas for a person to inspect.
    h, w = video.shape[1:]
    samples = []
    for t in ticks:
        middle = video[t, h//5:4*h//5, w//5:4*w//5]
        clipped = np.mean((middle < 6) | (middle > 249))
        samples.append(dict(frame=t, contrast=round(float(middle.std()), 2),
                            clipped=round(float(clipped), 3)))
    return dict(region='center60Percent', samples=samples, identity='UNVERIFIED')


def focus_proxy(video, ticks, window):
    samples = [sharpness(video[t]) for t in ticks]
    result = dict(samples=[dict(frame=t, grid=v) for t, v in zip(ticks, samples)],
                  crossover=None, targetIdentity='UNVERIFIED')
    data = np.array(samples)
    first, last = np.median(data[:2], 0), np.median(data[-2:], 0)
    diff = last-first
    a, b = int(np.argmin(diff)), int(np.argmax(diff))
    if diff[a] < -3 and diff[b] > 3 and first[a] > 1.3*first[b] and last[b] > 1.3*last[a]:
        # Require sustained change. Grid cells are NOT the planned objects.
        turned = data[:, b] > data[:, a]
        if turned[-2:].all():
            k = int(np.flatnonzero(~turned)[-1])+1
            result['crossover'] = dict(fromCell=a, toCell=b, frame=ticks[k],
                                       inMove=window[0] <= ticks[k] < window[1],
                                       crossings=int(np.count_nonzero(np.diff(turned))))
    return result


def beat_result(beat, rows, motion):
    lo, hi = beat['frames']
    selected = [row for row in rows if lo <= row['pair'][0] and row['pair'][1] < hi]
    bg = background(selected)
    observed = bg['observed']
    mode = motion['mode'] if beat['phase'] == 'move' else 'hold'
    expected = {'push': 'in', 'pull': 'out', 'hold': 'none'}.get(mode, motion['direction'])
    state = 'UNVERIFIED'
    if (mode in ('push', 'pull', 'hold', 'pan', 'tilt') and expected != 'unknown'
            and observed != 'unknown' and (observed != 'mixed' or mode == 'hold')
            and hi-lo >= 4 and selected and selected[-1]['pair'][1] == hi-1):
        state = 'CONSISTENT' if expected == observed else 'DEVIATION'
    return dict(phase=beat['phase'], frames=beat['frames'], expected=expected, status=state,
                background=bg, subject=subject(selected))


def measure(clip):
    video, count = decode(clip)
    motion, n = clip['motion'], FPS*clip['seconds']
    beats = motion['beats']
    # All beat endpoints are sampled. The one-frame gaps between consecutive
    # half-open beats count toward the whole trajectory only.
    ticks = sorted({f for beat in beats for a, b in [beat['frames']]
                    for f in [*range(a, b, STEP), b-1] if f < len(video)} | {len(video)-1})
    rows = [interval(video, a, b) for a, b in zip(ticks, ticks[1:])]
    bg, fg = background(rows), subject(rows)
    fg['readability'] = readability(video, ticks)
    segments = [beat_result(beat, rows, motion) for beat in beats]
    move = next(beat for beat in segments if beat['phase'] == 'move')
    focus = focus_proxy(video, ticks, move['frames'])
    reasons = [beat['phase']+'_'+beat['status'] for beat in segments if beat['status'] != 'CONSISTENT']
    unknown = any(beat['status'] == 'UNVERIFIED' for beat in segments)
    deviation = any(beat['status'] == 'DEVIATION' for beat in segments)
    if count < n or bg['valid'] < bg['total']:
        reasons.append('INCOMPLETE_TRAJECTORY')
        unknown = True
    if motion['mode'] == 'hold' and bg['observed'] != 'none':
        if bg['observed'] == 'unknown':
            reasons.append('CHECK_STABILITY')
            unknown = True
        else:
            reasons.append('HOLD_DRIFT')
            deviation = True
    if motion.get('focus') or 'CHECK_FOCUS_TIMING' in motion.get('risks', []):
        reasons.append('CHECK_FOCUS_TARGETS')
        unknown = True
    planned_subject = motion.get('subjectDirection', 'unknown')
    if planned_subject != 'unknown':
        if fg['direction'] not in ('unknown', planned_subject):
            reasons.append('CHECK_SUBJECT_DIRECTION')
            unknown = True
        elif planned_subject != 'none':
            reasons.append('CHECK_SUBJECT_IDENTITY')
            unknown = True
    state = 'UNVERIFIED' if unknown else 'DEVIATION' if deviation else 'CONSISTENT'
    return dict(shotId=clip['shotId'], sha256=clip['sha256'], frames=n, sourceFrames=count,
                width=480, height=video.shape[1]*2, status=state, confidence='low' if unknown else 'medium',
                reasons=reasons, background=bg, subject=fg, focus=focus, beats=segments, intervals=rows,
                endpoints=[dict(frame=f, luma=round(float(video[f].mean()), 2),
                                contrast=round(float(video[f].std()), 2)) for f in (0, len(video)-1)])


def cut(left, right):
    def edge(shot, index):
        endpoint = shot['endpoints'][index]
        rows = [row for row in shot['intervals'] if
                abs(row['pair'][0]-endpoint['frame']) <= 12 and abs(row['pair'][1]-endpoint['frame']) <= 12]
        return dict(**endpoint, background=background(rows), subject=subject(rows))
    end, start = edge(left, -1), edge(right, 0)
    return {'from': left['shotId'], 'to': right['shotId'], 'end': end, 'start': start,
            'lumaChange': round(start['luma']-end['luma'], 2), 'continuity': 'UNVERIFIED'}


def main():
    check(len(sys.argv) == 2, 'expected one private spec path')
    with private_file(Path(sys.argv[1]).absolute(), 32*1024*1024) as stream:
        clips = validate(json.loads(stream.read().decode('utf8'), object_pairs_hook=unique_object))
    shots = [measure(clip) for clip in clips]
    report = dict(schema='edit-mini/measurement-v1', fps=FPS, shots=shots,
                  cuts=[cut(a, b) for a, b in zip(shots, shots[1:])])
    print(json.dumps(report, allow_nan=False, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Invalid as exc:
        sys.exit(str(exc))
    except subprocess.TimeoutExpired:
        sys.exit('media tool timeout')
    except (OSError, LookupError, TypeError, ValueError, RuntimeError, OverflowError):
        sys.exit('invalid input or local tool failure')
