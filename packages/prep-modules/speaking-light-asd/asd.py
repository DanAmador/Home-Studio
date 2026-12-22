"""Who is speaking, face by face: Light-ASD (Liao et al., CVPR 2023, MIT) scores each person's face against the sound.

python3 -I asd.py <request.json>, the request:
  repo, weights   the Light-ASD checkout (its model/ code is imported) and its weights file
  video           read from `start` for `seconds` (seconds of the recording) at 25 fps, grey, upright (ffmpeg turns a phone clip)
  wav, offset     16 kHz mono 16-bit sound; `offset` is the second of the wav the video's second 0 is (0 for the recording's own)
  faces, samples  the face reader's lines ({"t", "faces": {"P1": [x, y, w, h, mouth?]}}) and its request, whose samples' person
                  boxes place a face the reader missed (where the face sits in the box where it was found) and say who is there
  out             where the scores go
  grow, level     the face's box is grown by `grow` before Light-ASD's own crop (Apple's face box is tighter than S3FD's, 1.4
                  measured best); `level` brings a dark stage's faces to the brightness and contrast Light-ASD normalises to
  ffmpeg, ffprobe the programs (on PATH when unsaid)
  chunk           seconds read at a time, so a long recording's crops stay small
Writes {"fps": 25, "start", "frames", "people": {"P1": {"score": [...], "mouth": [...], "seen": [...]}}}, per frame of 25 fps:
Light-ASD's score (a logit, speaking above 0; null where the person isn't there), the inner lips' opening over the face's
height, and 1 where a face was found within 0.2 s (0 where its place was guessed). Progress lines go to stderr.
"""

import json
import subprocess
import sys
import time

import numpy
import python_speech_features
import torch
import torch.nn.functional as F
from scipy import signal
from scipy.io import wavfile

FPS = 25
CROP = 0.40  # Light-ASD's crop scale: the face's box is padded by this before the mouth's half is kept.
DURATIONS = [1, 1, 1, 2, 2, 2, 3, 3, 4, 5, 6]  # Light-ASD's own windows, averaged (its Columbia_test.py).
FFMPEG, FFPROBE = None, None
THERE = 0.5  # A person is there at a frame when the people track has a box for them this close (seconds).


def say(phase, detail):
    print(json.dumps({"progress": {"phase": phase, "detail": detail}}), file=sys.stderr, flush=True)


def model_of(repo, weights):
    sys.path.insert(0, repo)
    from model.Model import ASD_Model  # noqa: E402  (the downloaded checkout's code)

    model, fc = ASD_Model(), torch.nn.Linear(128, 2)
    state = torch.load(weights, map_location="cpu")
    model.load_state_dict({k[len("model.") :]: v for k, v in state.items() if k.startswith("model.")})
    fc.load_state_dict({k[len("lossAV.FC.") :]: v for k, v in state.items() if k.startswith("lossAV.FC.")})
    return model.eval(), fc.eval()


def faces_of(lines, samples, start, frames):
    """Each person's face a frame (cx, cy, s = half the larger side, smoothed), its mouth, whether it was seen and whether they're there."""
    out = {}
    times = start + numpy.arange(frames) / FPS
    for p in sorted({p for s in samples for p in s["people"]}):
        boxes = [(s["t"], s["people"][p]) for s in samples if p in s["people"]]
        seen = [(l["t"], l["faces"][p]) for l in lines if p in l["faces"]]
        bt = numpy.array([t for t, _ in boxes])
        bb = numpy.array([b for _, b in boxes], dtype=float)
        nearest = numpy.clip(numpy.searchsorted(bt, times), 1, len(bt) - 1) if len(bt) > 1 else numpy.zeros(frames, dtype=int)
        if len(bt) > 1:
            nearest = numpy.where(abs(bt[nearest - 1] - times) <= abs(bt[nearest] - times), nearest - 1, nearest)
        there = abs(bt[nearest] - times) <= THERE
        if not there.any():
            continue
        box = bb[nearest]
        # Where the face sits in the person's box, as shares of the box's width, where it was seen.
        rel = []
        for t, f in seen:
            b = bb[numpy.argmin(abs(bt - t))]
            rel.append(((f[0] + f[2] / 2 - b[0]) / b[2], (f[1] + f[3] / 2 - b[1]) / b[2], max(f[2], f[3]) / 2 / b[2]))
        rx, ry, rs = numpy.median(numpy.array(rel), axis=0) if rel else (0.5, 0.12, 0.12)
        cx, cy, s = box[:, 0] + rx * box[:, 2], box[:, 1] + ry * box[:, 2], rs * box[:, 2]
        mouth, near = numpy.zeros(frames), numpy.zeros(frames)
        if seen:
            st = numpy.array([t for t, _ in seen])
            sf = [f for _, f in seen]
            j = numpy.searchsorted(st, times)
            a, z = numpy.clip(j - 1, 0, len(st) - 1), numpy.clip(j, 0, len(st) - 1)
            near = (numpy.minimum(abs(st[a] - times), abs(st[z] - times)) <= 0.2).astype(float)
            for i in numpy.nonzero((abs(st[a] - times) <= 1.0) & (abs(st[z] - times) <= 1.0))[0]:
                # Between two sightings a second or less away: the face is between them.
                fa, fz = sf[a[i]], sf[z[i]]
                k = 0 if st[z[i]] == st[a[i]] else (times[i] - st[a[i]]) / (st[z[i]] - st[a[i]])
                ca = (fa[0] + fa[2] / 2, fa[1] + fa[3] / 2, max(fa[2], fa[3]) / 2)
                cz = (fz[0] + fz[2] / 2, fz[1] + fz[3] / 2, max(fz[2], fz[3]) / 2)
                cx[i], cy[i], s[i] = (ca[n] + (cz[n] - ca[n]) * k for n in range(3))
                ma, mz = (fa[4] if len(fa) > 4 else 0), (fz[4] if len(fz) > 4 else 0)
                mouth[i] = ma + (mz - ma) * k
        # Light-ASD's own smoothing of a face track: a median over 13 frames.
        cx, cy, s = (signal.medfilt(v, kernel_size=13) for v in (cx, cy, s))
        out[p] = {"cx": cx, "cy": cy, "s": s, "mouth": mouth, "seen": near, "there": there}
    return out


def crops_of(video, W, H, start, at, count, track, grow):
    """The mouth's half of each face, 112 x 112 grey, for `count` frames from frame `at` (Light-ASD's crop of a grown face box)."""
    crops = {p: numpy.full((count, 112, 112), 110, dtype=numpy.uint8) for p in track}
    ff = subprocess.Popen([FFMPEG, "-v", "error", "-ss", f"{start + at / FPS:.3f}", "-i", video, "-t", f"{count / FPS:.3f}", "-vf", f"fps={FPS},format=gray", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    n = 0
    while n < count:
        raw = ff.stdout.read(W * H)
        if len(raw) < W * H:
            break
        img = numpy.frombuffer(raw, dtype=numpy.uint8).reshape(H, W)
        for p, f in track.items():
            i = at + n
            if not f["there"][i]:
                continue
            # Light-ASD's crop is a square of 2(1+CROP) half-sides from a half-side above the face's middle down, of which it keeps the
            # middle half: x within 0.7 half-sides of the middle, y from 0.3 above to 1.1 below. Grey 110 outside the picture, as there.
            s, cx, cy = f["s"][i] * grow, f["cx"][i], f["cy"][i]
            half = s * (1 + CROP) / 2
            x0, y0, side = int(round(cx - half)), int(round(cy - s + half)), max(2, int(round(2 * half)))
            patch = numpy.full((side, side), 110, dtype=numpy.uint8)
            xa, ya, xb, yb = max(0, x0), max(0, y0), min(W, x0 + side), min(H, y0 + side)
            if xb > xa and yb > ya:
                patch[ya - y0 : yb - y0, xa - x0 : xb - x0] = img[ya:yb, xa:xb]
            up = F.interpolate(torch.from_numpy(patch).float()[None, None], size=(112, 112), mode="bilinear", align_corners=False)
            crops[p][n] = up[0, 0].round().clamp(0, 255).byte().numpy()
        n += 1
    ff.stdout.read()
    ff.wait()
    return crops, n


def scores_of(model, fc, mfcc, vid):
    """Light-ASD's score a frame of `vid` against `mfcc` (100 a second), averaged over its windows."""
    nv = vid.shape[0]
    runs = []
    with torch.no_grad():
        for d in DURATIONS:
            scores = []
            for i in range(int(numpy.ceil(nv / (d * FPS)))):
                a = torch.FloatTensor(mfcc[i * d * 100 : (i + 1) * d * 100]).unsqueeze(0)
                v = torch.FloatTensor(vid[i * d * FPS : (i + 1) * d * FPS]).unsqueeze(0)
                # The sound has 4 frames a picture frame: both cut to the same span.
                m = min(a.shape[1] // 4, v.shape[1])
                if m < 1:
                    continue
                out = model.forward_audio_visual_backend(model.forward_audio_frontend(a[:, : m * 4]), model.forward_visual_frontend(v[:, :m]))
                scores.extend(fc(out)[:, 1].tolist())
            runs.append(scores[:nv] + [scores[-1] if scores else 0.0] * (nv - len(scores)))
    return numpy.mean(numpy.array(runs), axis=0)


def main():
    global FFMPEG, FFPROBE
    q = json.load(open(sys.argv[1]))
    FFMPEG, FFPROBE = q.get("ffmpeg"), q.get("ffprobe")
    if not FFMPEG or not FFPROBE:
        sys.exit("The request names no ffmpeg or ffprobe; the prep runner gives them.")
    video, start, seconds = q["video"], float(q["start"]), float(q["seconds"])
    offset, grow, level, chunk = float(q.get("offset", 0)), float(q.get("grow", 1.4)), bool(q.get("level", True)), float(q.get("chunk", 60))
    samples = json.load(open(q["samples"]))["samples"]
    lines = [json.loads(l) for l in open(q["faces"]) if l.strip()]
    probe = subprocess.run([FFPROBE, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation", "-of", "json", video], capture_output=True, check=True)
    st = json.loads(probe.stdout)["streams"][0]
    turned = any(abs(d.get("rotation", 0)) == 90 for d in st.get("side_data_list", []))
    W, H = (st["height"], st["width"]) if turned else (st["width"], st["height"])
    frames = int(seconds * FPS)
    began = time.time()
    track = faces_of(lines, samples, start, frames)
    rate, audio = wavfile.read(q["wav"], mmap=True)
    if rate != 16000:
        raise SystemExit(f"The sound is {rate} Hz, not 16000.")
    model, fc = model_of(q["repo"], q["weights"])
    torch.set_num_threads(int(q.get("threads", 4)))
    score = {p: numpy.full(frames, numpy.nan) for p in track}
    step = max(1, int(chunk * FPS))
    for at in range(0, frames, step):
        count = min(step, frames - at)
        here = {p: f for p, f in track.items() if f["there"][at : at + count].any()}
        if not here:
            continue
        crops, n = crops_of(video, W, H, start, at, count, here, grow)
        a0 = int(round((offset + start + at / FPS) * 16000))
        clip = numpy.asarray(audio[max(0, a0) : max(0, a0 + int(round(n / FPS * 16000)))])
        if clip.ndim > 1:
            clip = clip.mean(axis=1)
        if a0 < 0:
            clip = numpy.concatenate([numpy.zeros(-a0), clip])
        mfcc = python_speech_features.mfcc(clip, 16000, numcep=13, winlen=0.025, winstep=0.010)
        for p, c in crops.items():
            there = here[p]["there"][at : at + n]
            vid = c[:n].astype(numpy.float32)
            if level and there.any():
                # A dark stage: the face brought to the brightness and contrast Light-ASD normalises to (0.4161, 0.1688), one gain for
                # the chunk so its frames keep their differences.
                x = vid[there]
                vid = numpy.clip((vid - x.mean()) / max(float(x.std()), 1.0) * 0.1688 * 255 + 0.4161 * 255, 0, 255)
            s = scores_of(model, fc, mfcc, vid)
            score[p][at : at + len(s)] = numpy.where(there[: len(s)], s, numpy.nan)
        say("scoring", f"{min(frames, at + count) / FPS:.0f} of {seconds:.0f} s in {time.time() - began:.0f} s")
    people = {}
    for p, f in track.items():
        people[p] = {
            "score": [None if numpy.isnan(x) else round(float(x), 3) for x in score[p]],
            "mouth": [round(float(x), 4) for x in f["mouth"]],
            "seen": [int(x) for x in f["seen"]],
        }
    json.dump({"fps": FPS, "start": start, "frames": frames, "people": people}, open(q["out"], "w"))
    say("scored", f"{len(people)} people over {seconds:.0f} s in {time.time() - began:.0f} s")


if __name__ == "__main__":
    main()
