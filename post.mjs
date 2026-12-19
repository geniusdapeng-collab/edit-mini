// Local portrait-video finishing. No shell, network input, provider or uploaded font.
// Hard product rule: never add a watermark, persistent credit or AI-generated badge.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FPS = 24
const RATE = 48000
const local = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp3,wav,flac,aiff,ogg,matroska,webm']
const audio = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo'
const INTRO = 1.4
export const WATERMARK_FORBIDDEN_FIELDS = Object.freeze([
  'credit','credits','watermark','watermarkText','watermarkImage','logo','badge','aiLabel','aiBadge','stamp'
])
const AI_OVERLAY_LABEL = /AI\s*生成|由\s*AI\s*(?:生成|制作|创作)|人工智能\s*生成|AIGC|AI[-\s]?generated|generated\s+by\s+AI/iu

function check(ok, message) {
  if (!ok) throw new Error(message)
}

export function assertNoWatermark(spec) {
  check(spec && typeof spec === 'object' && !Array.isArray(spec), 'Missing post specification')
  for (const key of WATERMARK_FORBIDDEN_FIELDS) check(spec[key] === undefined, 'WATERMARK_FORBIDDEN ' + key)
  const overlays = [['title',spec.title], ['kicker',spec.kicker],
    ...(Array.isArray(spec.captions) ? spec.captions.map(cue => ['caption',cue?.text]) : [])]
  for (const [field,value] of overlays) if (typeof value === 'string' && AI_OVERLAY_LABEL.test(value))
    throw new Error('WATERMARK_FORBIDDEN ' + field + ' AI label')
  return true
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 600000,
    maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: process.env.HOME } })
  if (result.error) throw result.error
  check(result.status === 0, command + ' failed: ' + result.stderr.slice(-1500))
  check(!/failed to find any fallback|fontselect: failed|failed to select font/i.test(result.stderr),
    'Missing subtitle glyphs. Install PingFang SC or Noto Sans CJK SC.')
  return result
}

function localFile(file) {
  check(typeof file === 'string' && isAbsolute(file) && statSync(file).isFile(), 'Expected an absolute local file')
}

// Decode the exact bytes that were checked, even if the original path is reused.
function snapshot(clip, index, directory) {
  if (clip.sha256 === undefined) return clip
  localFile(clip.file)
  const file = join(directory, 'clip-' + index)
  copyFileSync(clip.file, file, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = openSync(file, 'r')
  try {
    let n
    while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, n))
  } finally {
    closeSync(fd)
  }
  check(hash.digest('hex') === clip.sha256.toLowerCase(), 'SHA-256 mismatch for clip ' + (index + 1))
  return { ...clip, file }
}

function probe(file) {
  localFile(file)
  const { stdout, stderr } = run('ffprobe', ['-v', 'error', ...local, '-count_frames', '-show_entries',
    'stream=codec_type,codec_name,width,height,sample_aspect_ratio,avg_frame_rate,nb_read_frames,start_time,duration:stream_side_data=rotation:format=duration',
    '-of', 'json', file])
  check(!stderr, 'Media decode error: ' + stderr.slice(-500))
  const { streams, format } = JSON.parse(stdout)
  const video = streams.find(s => s.codec_type === 'video')
  const sound = streams.find(s => s.codec_type === 'audio')
  check(sound?.nb_read_frames > 0, 'Missing audio stream: ' + file)
  return { video, sound, seconds: Number(format.duration) }
}

function inspect(clip, size) {
  const { video: v, sound: a } = probe(clip.file)
  check(v?.nb_read_frames > 0 && v.height >= v.width * 1.4 && !(v.width % 2 || v.height % 2)
    && !v.side_data_list?.some(x => x.rotation) && (!v.sample_aspect_ratio || v.sample_aspect_ratio === '1:1'),
    'Expected unrotated portrait video with square pixels')
  check(!size || (v.width === size.width && v.height === size.height), 'Clip dimensions differ')
  check(Math.abs(v.duration - clip.seconds) <= 1 / FPS + 0.001 && Math.abs(a.duration - clip.seconds) <= 0.10,
    'Clip duration mismatch: ' + clip.file)
  check(Math.abs(Number(v.start_time ?? 0) - Number(a.start_time ?? 0)) < 0.05, 'Misaligned audio start')
  return v
}

// Only the compositor can add ASS override tags. A single explicit newline
// chooses the editorial break in a two-line title or caption.
function label(value, limit, field) {
  const rows = typeof value === 'string' ? value.split('\n') : []
  const canWrap = field === 'title' || field === 'caption'
  check(rows.length && rows.length <= (canWrap ? 2 : 1) &&
    rows.every(s => s.trim() && Array.from(s).length <= limit / rows.length &&
      !/[{}\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)), 'Invalid ' + field + ' (max ' + limit + ' characters)')
}

// Keep the approved transcript intact. Only the painted copy loses punctuation.
// Preserve intentional line breaks and word boundaries, including numeric groups.
export function captionText(text) {
  return text.split('\n').map(row => row
    .replace(/(?<=\p{L})['’](?=\p{L})/gu, '')
    .replace(/\p{P}+/gu, ' ')
    .replace(/\s+/gu, ' ').trim()
  ).filter(Boolean).join('\n')
}

export function validate(spec) {
  check(Array.isArray(spec?.clips) && spec.clips.length, 'Missing clips')
  assertNoWatermark(spec)
  check(spec.language === undefined || ['zh','en'].includes(spec.language), 'Expected zh or en language')
  const english = spec.language === 'en'
  let frames = 0
  for (const clip of spec.clips) {
    check(Number.isFinite(clip?.seconds) && clip.seconds > 0 && Number.isSafeInteger(clip.seconds * FPS),
      'Duration must be positive and align to 24 fps')
    if (clip.sha256 !== undefined) check(typeof clip.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(clip.sha256),
      'Expected a 64-digit hexadecimal sha256')
    frames += clip.seconds * FPS
  }
  const seconds = frames / FPS
  check(seconds >= 1.5 && seconds <= 3600, 'Expected a short film, 1.5 to 3600 seconds')
  check(spec.titlePosition === undefined || ['upper','lower'].includes(spec.titlePosition),
    'Expected upper or lower titlePosition')
  if (spec.coverFrame !== undefined) check(Number.isSafeInteger(spec.coverFrame) &&
    spec.coverFrame >= 0 && spec.coverFrame < frames, 'Expected zero-based coverFrame inside the film')
  label(spec.title, english ? 28 : 16, 'title')
  if (english) wordLines(spec.title, 14)
  label(spec.kicker, 18, 'kicker')
  check(Array.isArray(spec.captions), 'Missing captions')
  let last = 0
  for (const cap of spec.captions) {
    label(cap?.text, english ? 52 : 30, 'caption')
    const visible = captionText(cap.text)
    if (english && visible) wordLines(visible, 26)
    check(Number.isFinite(cap.start) && Number.isFinite(cap.end) && cap.start >= last &&
      cap.end >= cap.start + 0.10 - 1e-8 && cap.end <= seconds, 'Caption timing outside timeline or overlapping')
    last = cap.end
  }
  return seconds
}

function stamp(seconds) {
  const cs = Math.round(seconds * 100)
  const two = n => String(n).padStart(2, '0')
  return Math.floor(cs / 360000) + ':' + two(Math.floor(cs / 6000) % 60) + ':' +
    two(Math.floor(cs / 100) % 60) + '.' + two(cs % 100)
}

// No hyphenation or truncation. Ask the editor for a shorter timed cue if needed.
export function wordLines(text, limit) {
  if (text.includes('\n')) return text.split('\n').map(row=>row.trim())
  const value = text.trim()
  if (Array.from(value).length <= limit) return [value]
  let best, score = Infinity
  for (const {index} of value.matchAll(/\s+/gu)) {
    const left = value.slice(0,index).trimEnd(), right = value.slice(index).trimStart()
    const a = Array.from(left).length, b = Array.from(right).length
    if (Math.max(a,b) <= limit && Math.abs(a-b) < score) {
      best = [left,right]
      score = Math.abs(a-b)
    }
  }
  check(best, 'Cannot fit two lines without splitting a word. Shorten the title or split the caption into timed cues.')
  return best
}

// Balance two lines and prefer breaking after punctuation.
function lines(text, limit, language) {
  if (language === 'en') return wordLines(text, limit === 8 ? 14 : 26)
  if (text.includes('\n')) return text.split('\n').map(line => line.trim())
  const letters = Array.from(text.trim())
  if (letters.length <= limit) return [text.trim()]
  const scores = []
  const punctuation = /[。，？！：；、,.:;!? ]/
  for (let i = letters.length - limit; i <= limit; i++) {
    const score = Math.abs(letters.length / 2 - i) + (punctuation.test(letters[i]) ? 7 : 0) -
      (punctuation.test(letters[i - 1]) ? 5 : 0)
    scores.push({ i, score })
  }
  const { i } = scores.sort((a, b) => a.score - b.score)[0]
  return [letters.slice(0, i).join('').trim(), letters.slice(i).join('').trim()]
}

function widthUnits(text, language) {
  if (language !== 'en') return Array.from(text).length
  return Math.ceil(Array.from(text).reduce((n,c) =>
    n + (/[a-z0-9 .,?!'’-]/.test(c) && !/[mw]/.test(c) ? 0.68 : 1), 0))
}

function subtitles(spec, size, seconds, cover) {
  const h = Math.round(size.height * 480 / size.width)
  const font = process.platform === 'darwin' ? 'PingFang SC' : 'Noto Sans CJK SC'
  const data = ['[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 480', 'PlayResY: ' + h,
    'ScaledBorderAndShadow: yes', 'WrapStyle: 2', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Base,' + font + ',28,&H00EFFBFF,&H00FFFFFF,&H7A100D0A,&H75130E0A,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text']
  function draw(layer, start, end, tags, content) {
    data.push('Dialogue: ' + layer + ',' + stamp(start) + ',' + stamp(end) +
      ',Base,,0,0,0,,{' + tags + '}' + content)
  }
  const at = (x, y) => '\\pos(' + x + ',' + y + ')'
  const lower = spec.titlePosition === 'lower'
  const amber = lower ? '\\1c&H94D6FF&' : '\\1c&H58BCFF&'
  const shadow = '\\shad1.5\\bord0.65\\blur0.55'
  const intro = '\\fad(0,185)'
  function panel(layer, start, end, x, y, w, height, color, extra = '') {
    const r = Math.min(7, height / 2)
    const path = ['m',r,0,'l',w-r,0,'b',w,0,w,0,w,r,'l',w,height-r,'b',w,height,w,height,w-r,height,
      'l',r,height,'b',0,height,0,height,0,height-r,'l',0,r,'b',0,0,0,0,r,0].join(' ')
    draw(layer, start, end, '\\an7' + at(x,y) + color + extra + '\\p1', path)
  }
  const dark = '\\1c&H15110D&\\1a&H61&'
  const bottom = Math.round(h * 0.806)
  const captionTop = rows => bottom - rows * 33 - 10
  const y = Math.round(h * (lower ? 0.55 : 0.14))
  const title = lines(spec.title, 8, spec.language)
  const width = Math.max(...title.map(t => widthUnits(t, spec.language)))
  // Reserve any simultaneous caption rows in both layouts of the same lower title.
  let titleEnd = bottom
  if (lower) for (const caption of spec.captions) {
    if (caption.start >= INTRO) break
    titleEnd = Math.min(titleEnd, captionTop(lines(caption.text, 15, spec.language).length) - 8)
  }
  const fs = Math.min(69, Math.floor(415 / width), Math.floor((titleEnd - y - 20) / title.length))
  if (lower) panel(0, 0, INTRO, -120, y - 12, 720, h - y + 120, dark, intro + '\\blur36')
  else panel(0, 0, INTRO, -120, -100, 665, y + 155 + title.length * fs, dark, intro + '\\blur45')
  panel(1, 0, INTRO, 35, y - 2, 25, 4, amber, intro)
  draw(2, 0, INTRO, '\\an4' + at(70,y) + intro + amber + shadow + '\\fs19\\fsp1.2', spec.kicker)
  title.forEach((t, i) => {
    draw(2, 0, INTRO, '\\an4' + at(31,y + 20 + fs * (i + 0.5)) + intro + shadow +
      (i || (lower && title.length === 1) ? amber : '') + '\\fs' + fs, t)
  })
  if (!cover) for (const { start, end, text } of spec.captions) {
    const rows = lines(text, 15, spec.language)
    const rowWidth = Math.max(...rows.map(t => widthUnits(t, spec.language)))
    const fs = Math.min(33, Math.floor(420 / rowWidth))
    const width = Math.min(416, Math.round(28 + rowWidth * fs * 0.86))
    const top = captionTop(rows.length)
    const fade = '\\fad(38,42)'
    panel(1, start, end, 240 - width/2, top, width, bottom - top, dark, fade)
    rows.forEach((t,i) => draw(2, start, end, at(240,top + 21 + 33*i) + fade + shadow + '\\fs' + fs, t))
  }
  return data.join('\n') + '\n'
}

function compile(spec, seconds) {
  const args = ['-nostdin','-hide_banner','-v','warning','-xerror']
  const graph = []
  const sources = []
  spec.clips.forEach(({ file, seconds: duration }, i) => {
    args.push(...local, '-i', file)
    const samples = Math.round(duration * RATE)
    graph.push('[' + i + ':v:0]setpts=PTS-STARTPTS,fps=24,tpad=stop=1:stop_mode=clone,trim=end_frame=' +
      duration * FPS + ',setpts=N/(24*TB),setsar=1,format=yuv420p[v' + i + ']')
    graph.push('[' + i + ':a:0]' + audio + ',apad=whole_len=' + samples + ',atrim=end_sample=' +
      samples + ',asetpts=N/SR/TB[a' + i + ']')
    sources.push('[v' + i + '][a' + i + ']')
  })
  graph.push(sources.join('') + 'concat=n=' + sources.length + ':v=1:a=1[video][native]',
    '[video]fps=24,split[plain][art]', '[native]asplit[raw][program]',
    '[art]fade=t=out:s=' + (seconds * FPS - 7) + ':n=6,ass=final.ass[finished]',
    '[program]loudnorm=I=-16:TP=-2:LRA=11,' + audio + '[voice]')
  let mix = '[voice]'
  if (spec.bgm !== undefined) {
    args.push('-stream_loop', '-1', ...local, '-i', spec.bgm)
    graph.push('[' + sources.length + ':a:0]' + audio + ',atrim=end_sample=' + Math.round(seconds * RATE) +
      ',asetpts=N/SR/TB,loudnorm=I=-31:TP=-9:LRA=8,' + audio + ',afade=t=in:d=0.35,afade=t=out:st=' +
      (seconds - 1) + ':d=1[music]', '[voice][music]amix=inputs=2:duration=first:normalize=0[blended]')
    mix = '[blended]'
  }
  graph.push(mix + 'alimiter=limit=0.88:level=false:latency=true,afade=t=out:st=' +
    (seconds - 0.22) + ':d=0.22,atrim=end_sample=' + Math.round(seconds * RATE) + '[sound]')
  args.push('-filter_complex', graph.join(';'))
  for (const [v, a, file] of [['plain','raw','clean.mp4'], ['finished','sound','final.mp4']]) {
    args.push('-map','[' + v + ']','-map','[' + a + ']','-map_metadata','-1','-map_chapters','-1',
      '-c:v','libx264','-preset','fast','-crf','16','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k',
      '-ar','48000','-ac','2','-movflags','+faststart','-t',String(seconds),file)
  }
  return args
}

export function render(spec, directory) {
  const seconds = validate(spec)
  const out = resolve(directory)
  const titlePosition = spec.titlePosition ?? 'upper'
  const coverFrame = spec.coverFrame ?? 0
  const lower = titlePosition === 'lower'
  const files = ['clean.mp4', 'cover.png', ...(lower ? ['title-overlay.png'] : []), 'final.mp4']
  check(!files.some(f => existsSync(join(out,f))), 'Output already exists')
  const verifiedClips = spec.clips.filter(clip => clip.sha256 !== undefined).length
  const snapshots = verifiedClips ? mkdtempSync(join(tmpdir(), 'edit-clips-')) : undefined
  try {
    const clips = spec.clips.map((clip, index) => snapshot(clip, index, snapshots))
    const captions = spec.captions.map(cue => ({ ...cue, text: captionText(cue.text) }))
      .filter(cue => cue.text)
    return finish({ ...spec, clips, captions }, { directory: out, files, seconds, titlePosition, coverFrame, verifiedClips })
  } finally {
    if (snapshots) rmSync(snapshots, { recursive: true, force: true })
  }
}

function finish(spec, receipt) {
  const { directory: out, files, seconds, titlePosition, coverFrame } = receipt
  let size
  for (const clip of spec.clips) size = inspect(clip, size)
  if (spec.bgm !== undefined) check(probe(spec.bgm).seconds > 0, 'Invalid BGM')
  mkdirSync(out, { recursive: true })
  const work = mkdtempSync(join(out, '.post-'))
  try {
    for (const p of ['cover','final']) {
      writeFileSync(join(work,p + '.ass'), subtitles(spec,size,seconds,p === 'cover'))
    }
    run('ffmpeg', compile(spec,seconds), work)
    // Reset just the chosen still to t=0 so the title survives picks beyond the opening.
    const png = ['-nostdin','-v','warning','-xerror']
    const still = ['-frames:v','1','-update','1']
    run('ffmpeg', [...png,'-i','clean.mp4','-vf',
      'trim=start_frame=' + coverFrame + ',setpts=PTS-STARTPTS,ass=cover.ass', ...still,'cover.png'], work)
    if (titlePosition === 'lower') {
      // Over opaque white and black, the difference is the background fraction.
      // This also captures the soft shadow correctly on builds that attenuate ASS alpha twice.
      const canvas = ':s=' + size.width + 'x' + size.height + ':d=0.1,format=rgb24,ass=cover.ass'
      const graph = ['color=c=black' + canvas + ',split[ink][dark]',
        'color=c=white' + canvas + ',extractplanes=r[white]',
        '[dark]extractplanes=r[black]', '[white][black]blend=all_mode=subtract,negate[mask]',
        '[ink][mask]alphamerge,format=gbrap,unpremultiply=inplace=1,format=rgba']
      run('ffmpeg', [...png,'-filter_complex',graph.join(';'), ...still,'title-overlay.png'], work)
    }
    for (const name of ['clean.mp4','final.mp4']) {
      const { video, sound, seconds: length } = probe(join(work,name))
      check(video?.width === size.width && video.height === size.height &&
        Number(video.nb_read_frames) === seconds * FPS && video.avg_frame_rate === '24/1' &&
        video.codec_name === 'h264' && sound.codec_name === 'aac' &&
        Math.abs(sound.duration - seconds) <= 0.025 && Math.abs(length - seconds) < 0.002,
        'Output verification failed: ' + name)
    }
    // Publish the playable file last. Hard links refuse to overwrite any existing output.
    for (const name of files) linkSync(join(work,name),join(out,name))
    return { ...receipt, width: size.width, height: size.height,
      fps: FPS, frames: seconds * FPS, titleOverlaySeconds: INTRO, bgm: spec.bgm !== undefined, watermarkFree: true }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export async function renderTask(spec, directory, task) {
  const { Ledger, ledgerPath } = await import('./ledger.mjs')
  const { reviewedSources } = await import('./task-post.mjs')
  const { readLocal } = await import('./revisions.mjs')
  const { needsMotionAcceptance, verifyMotionAcceptance } = await import('./motion-gate.mjs')
  const db = new Ledger(ledgerPath(), { readOnly:true })
  let source, motionGate
  try {
    source = reviewedSources(spec, resolve(task), db)
    const candidate = readLocal(join(task, 'candidate.' + source.digest + '.json'))
    if (needsMotionAcceptance(candidate)) {
      // A v2 plan passing the cool quota is not evidence that a single selected
      // camera move exists in the generated media. Force the post-generation
      // measurement and its reviewed acceptance into the delivery path.
      const acceptanceFile = join(task, 'motion-acceptance.json')
      check(existsSync(acceptanceFile), 'MOTION_ACCEPTANCE_REQUIRED: ' + acceptanceFile)
      const acceptance = readLocal(acceptanceFile)
      const { measureTask } = await import('./motion-report.mjs')
      const report = measureTask(task, spec, db)
      motionGate = verifyMotionAcceptance({ candidate, report, acceptance, digest: source.digest })
    }
  } finally {
    db.close()
  }
  return { ...render({ ...spec, language:source.language }, directory), source,
    ...(motionGate ? { motionGate } : {}) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , file, out, flag, task] = process.argv
    check(process.argv.length === 4 || (process.argv.length === 6 && flag === '--task' && task),
      'Usage: node post.mjs spec.json OUTDIR [--task DIR]')
    const spec = JSON.parse(readFileSync(file, 'utf8'))
    console.log(JSON.stringify(task ? await renderTask(spec, out, task) : render(spec, out)))
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON' : error.message)
    process.exitCode = 1
  }
}
