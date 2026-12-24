#!/usr/bin/env python3
"""A whole call by ear: dc in the demo, called by somebody who repeats what we say 1.5 s later, with a sound
server of its own that has no hardware and nothing of the user's. A voice speaks into a made-up microphone;
what comes out of the speakers is compared with it: how late it is, how even, and what is missing.

    tests/hear.py [SECONDS]            needs pipewire, wireplumber, espeak-ng, ffmpeg, numpy; keeps its files in ~/.cache/dc-hear
    systemd-run --user --scope -q -p CPUWeight=10000 tests/hear.py      on a busy computer, where sound may still have gaps

On a busy computer this sound server itself stands still now and then, also without dc; what was on its way then does not
count. dc's own counters are at the end of links.txt (lost, dry, skipped, late, gaps).
"""
import fcntl, os, pty, re, select, shutil, signal, struct, subprocess, sys, termios, time
import numpy as np

here = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
home = os.path.expanduser(os.environ.get('HEAR_HOME', '~/.cache/dc-hear')); seconds = float(sys.argv[1]) if len(sys.argv) > 1 else 30
name = os.path.basename(home); demo = os.path.expanduser(f'~/.cache/dc-cbang-demo/{name}')
RATE = 48000; ECHO = 1500
os.makedirs(home, exist_ok=True)
env = dict(os.environ)
for k in ('DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER', 'PIPEWIRE_REMOTE'): env.pop(k, None)
run = f'/tmp/dc-hear-{os.getpid()}'; os.mkdir(run, 0o700); conf = f'{home}/conf'; os.makedirs(conf, exist_ok=True)
sound = dict(env, XDG_RUNTIME_DIR=run, PIPEWIRE_RUNTIME_DIR=run, XDG_STATE_HOME=conf, XDG_CONFIG_HOME=conf, PULSE_SERVER=f'unix:{run}/pulse/native', SDL_AUDIO_DRIVER='pipewire')
started = []
def start(*args, **more): p = subprocess.Popen(args, stdout=open(f'{home}/{args[0]}.log', 'w'), stderr=subprocess.STDOUT, env=sound, **more); started.append(p); return p
def ask(*args): return subprocess.run(args, capture_output=True, text=True, env=sound).stdout
def until(what, why):
    for _ in range(500):
        if what(): return
        time.sleep(0.02)
    raise SystemExit(why)

def words():
    """2 s of nothing and 9 s of speech, again and again."""
    subprocess.run(['espeak-ng', '-v', 'en-us+m7', '-s', '150', '-w', f'{home}/say.wav', 'This is what the microphone hears. One, two, three, four, five, six, seven, eight, nine, ten.'], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{home}/say.wav', '-af', 'volume=0.7,adelay=2000', '-ar', str(RATE), '-ac', '1', f'{home}/once.wav'], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-stream_loop', '30', '-i', f'{home}/once.wav', f'{home}/mic.wav'], check=True)

def call(fd):
    """Drives the demo: waits until it is online, has somebody call, answers with the mouse."""
    seen = b''; on = None; done = 0; began = time.time()
    while time.time() - began < 400:
        if select.select([fd], [], [], 0.05)[0]:
            try: seen += os.read(fd, 65536)
            except OSError: raise SystemExit('dc ended: ' + seen[-600:].decode('utf8', 'replace'))
        if on is None and b'Online' in seen: on = time.time()
        if on and done == 0 and time.time() > on + 1:
            truth = open(f'{demo}/changeable/assets/truth.txt').read(); token = open(f'{demo}/changeable/assets/token.txt').read()
            zone = subprocess.run([f'{here}/tools/zone'], capture_output=True, text=True, env=env).stdout.strip()
            port = re.search(r'^port (\d+)', truth, re.M)[1]
            subprocess.run(['curl', '-sk', '-X', 'POST', '-H', 'host: discord.com', '-H', f'authorization: {token}', '-H', f'x-discord-timezone: {zone}', f'https://127.0.0.1:{port}/api/v9/test/rings'], env=env); done = 1
        if on and done == 1 and time.time() > on + 2.5:
            for col in range(60, 112, 2): os.write(fd, b'\x1b[<0;%d;40M\x1b[<0;%d;40m' % (col, col)); time.sleep(0.02)
            done = 2
        if done == 2 and time.time() > on + 3 + seconds:
            open(f'{home}/screen.txt', 'wb').write(seen); open(f'{home}/links.txt', 'w').write(ask('pw-link', '-l') + ask('pw-cli', 'ls', 'Node') + ask('pw-metadata') + ask(f'{here}/tools/cbang', 'audio', demo) + ask(f'{here}/tools/cbang', 'perf', demo) + ask(f'{here}/tools/cbang', 'dump', demo, *(f'Sound::{x}' for x in ('lost', 'dry', 'skipped', 'late', 'gaps', 'goal')))); return
    raise SystemExit('dc did not come up')

def read(path): return np.frombuffer(open(path, 'rb').read()[: os.path.getsize(path) // 4 * 4], dtype='<f4')
def level(x): return 10 * np.log10(max(float((x ** 2).mean()), 1e-12))
def find(x, s):
    """Where s is in x, and how alike it is there (1: the same)."""
    m = 1 << int(np.ceil(np.log2(len(x) + len(s)))); k = np.fft.irfft(np.fft.rfft(x, m) * np.conj(np.fft.rfft(s, m)), m)[: len(x) - len(s) + 1]
    c = np.cumsum(np.r_[0, x.astype('f8') ** 2]); e = c[len(s):] - c[: len(k)]
    q = np.where(e > 1e-3, k / np.sqrt((s.astype('f8') ** 2).sum() * np.maximum(e, 1e-3)), 0); j = int(np.argmax(q)); return j, float(q[j])

def holes(mic):
    """When the sound server stood still, which it does on a busy computer: from then on the recording of the microphone lacks some of what was played."""
    played = np.fromfile(f'{home}/mic.wav', 'i2')[22:].astype('f4') / 32768; piece = RATE * 3 // 10; lacks = None; before = 0; found = []
    for at in range(0, len(mic) - piece, piece):
        s = mic[at: at + piece]
        if level(s) < -45: continue
        first = 0 if lacks is None else max(0, at + lacks - RATE); j, q = find(played[first: None if lacks is None else first + 3 * RATE], s); now = first + j - at
        if q < 0.9: continue
        if lacks is not None and abs(now - lacks) > RATE // 100: found.append((before / RATE, at / RATE + 0.3))
        lacks = now; before = at
    return found

def compare():
    mic = read(f'{home}/mic.f32'); out = read(f'{home}/out.f32').reshape(-1, 2).mean(1)
    n = min(len(mic), len(out)); print(f'recorded: {len(mic) / RATE:.2f} s of the microphone, {len(out) / RATE:.2f} s of the speakers'); mic, out = mic[-n:], out[-n:]       # they end together, but may not begin so
    piece = RATE * 3 // 10; found = []; stood = holes(mic)
    if stood: print('the sound server stood still at', ', '.join(f'{b:.1f}' for _, b in stood), '(what was on its way then is left out)')
    for at in range(0, min(len(mic), len(out)) - 4 * RATE, piece):
        if any(a - ECHO / 1000 - 0.8 < at / RATE < b for a, b in stood): continue
        s = mic[at: at + piece]
        if level(s) < -45: continue
        x = out[at: at + 3 * RATE + piece]; j, q = find(x, s); found.append((at / RATE, j * 1000 / RATE, q))
    began = next((i for i in range(len(found)) if all(q > 0.6 for _, _, q in found[i: i + 4])), None)
    if began is None: print('hear: 0 right, 1 wrong'); print('nothing came back; levels by second:', [round(level(out[i: i + RATE])) for i in range(0, len(out) - RATE, RATE)]); return 1
    good = found[began:]; late = np.array([m for _, m, q in good if q > 0.6]) - ECHO; lost = [(round(a, 1), round(q, 2)) for a, _, q in good if q <= 0.6]
    print(f'{len(good)} pieces of 0.3 s: {len(lost)} not recognised {lost[:6]}; late by {np.median(late):.0f} ms, from {late.min():.0f} to {late.max():.0f}; alike {np.median([q for _, _, q in good]):.2f}')
    w = RATE // 100; e = np.array([level(out[i: i + w]) for i in range(0, len(out) - w, w)]); m = np.array([level(mic[i: i + w]) for i in range(0, len(mic) - w, w)])
    ok = len(good) >= 20 and len(lost) <= len(good) * 0.04 and np.median(late) < 400 and late.max() - late.min() < 200
    print(f'hear: {int(ok)} right, {int(not ok)} wrong'); return int(not ok)

pid = 0
try:
    words()
    start('pipewire'); until(lambda: 'core.name' in ask('pw-cli', 'info', '0'), 'the sound server did not start')
    start('wireplumber', '-p', 'policy')
    ask('pw-cli', 'create-node', 'adapter', '{ factory.name=support.null-audio-sink node.name=speakers node.description=Speakers media.class=Audio/Sink object.linger=true audio.position=[FL FR] audio.rate=48000 }')
    until(lambda: 'speakers' in ask('pw-cli', 'ls', 'Node'), 'no speakers')
    start('pipewire-pulse'); until(lambda: os.path.exists(f'{run}/pulse/native'), 'no PulseAudio')
    env2 = dict(sound, DC_DEMO_NAME=name, DC_DEMO_SOUND='1', DC_DEMO_ECHO=str(ECHO), DC_DEMO_ANSWER_MS='300', TERM='xterm-256color')
    pid, fd = pty.fork()
    if pid == 0: os.chdir(here); os.execvpe('./demo', ['./demo'], env2)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 130, 0, 0))
    start('pw-cat', '-p', '--target', '0', '-P', '{ node.name=voice node.description="A voice" media.class=Audio/Source }', f'{home}/mic.wav')
    until(lambda: re.search(r'port.name = "[a-z]*_MONO"', ask('pw-cli', 'ls', 'Port')), 'no microphone')
    raw = ['--raw', '--format', 'f32', '--rate', str(RATE)]
    began = time.time(); recorders = []
    # record from when it is up: both at once, by two of the same program
    def record():
        recorders.append(start('pw-cat', '-r', '--target', 'voice', *raw, '--channels', '1', f'{home}/mic.f32')); recorders.append(start('pw-cat', '-r', '--target', 'speakers', '-P', '{ stream.capture.sink=true }', *raw, '--channels', '2', f'{home}/out.f32'))
    record(); call(fd)
    for r in recorders: r.send_signal(signal.SIGINT)
    for r in recorders: r.wait()
    os.write(fd, b'\x03'); time.sleep(0.5)
    code = compare()
finally:
    if pid:
        try: os.kill(pid, signal.SIGTERM)
        except OSError: pass
    for p in reversed(started): p.kill(); p.wait()
    shutil.rmtree(run, ignore_errors=True)
sys.exit(code)
