#!/usr/bin/env python3
"""Our own stream of a real screen, with real programs that play: a nested X screen with a clock on it, and a sound
server of its own that has no hardware and nothing of the user's. dc runs in the demo, in a call with somebody who
talks. Who watches must see that screen and hear the program that plays, but not the call.

    tests/show.py            needs dwm (nested screens), pipewire, wireplumber, ffmpeg, numpy; keeps its files in ~/.cache/dc-show
"""
import fcntl, os, pty, re, select, shutil, signal, struct, subprocess, sys, termios, time
import numpy as np

here = os.path.dirname(os.path.dirname(os.path.realpath(__file__))); home = os.path.expanduser('~/.cache/dc-show'); name = 'show'; screen = 'dcshow'
demo = os.path.expanduser(f'~/.cache/dc-cbang-demo/{name}'); RATE = 48000; right = wrong = 0
os.makedirs(home, exist_ok=True)
for f in ('got.h264', 'got.opus', 'seen.png', 'was.png', 'out.f32'):
    if os.path.exists(f'{home}/{f}'): os.remove(f'{home}/{f}')
env = dict(os.environ)
for k in ('DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'PULSE_SERVER', 'PIPEWIRE_REMOTE'): env.pop(k, None)
run = f'/tmp/dc-show-{os.getpid()}'; os.mkdir(run, 0o700); conf = f'{home}/conf'; os.makedirs(conf, exist_ok=True)
own = dict(env, XDG_RUNTIME_DIR=run, PIPEWIRE_RUNTIME_DIR=run, XDG_STATE_HOME=conf, XDG_CONFIG_HOME=conf, PULSE_SERVER=f'unix:{run}/pulse/native', SDL_AUDIO_DRIVER='pipewire')      # SDL_AUDIODRIVER would keep cbang from its own way out, which is PulseAudio's
own.pop('SDL_AUDIODRIVER', None)
started = []
def start(*args, **more): p = subprocess.Popen(args, stdout=open(f'{home}/{args[0]}.log', 'w'), stderr=subprocess.STDOUT, env=own, **more); started.append(p); return p
def ask(*args): return subprocess.run(args, capture_output=True, text=True, env=own).stdout
def until(what, why):
    for _ in range(500):
        if what(): return
        time.sleep(0.02)
    raise SystemExit(why)
def check(good, what):
    global right, wrong
    if good: right += 1
    else: wrong += 1; print('WRONG:', what)

def trick(which):
    truth = open(f'{demo}/changeable/assets/truth.txt').read(); token = open(f'{demo}/changeable/assets/token.txt').read()
    zone = subprocess.run([f'{here}/tools/zone'], capture_output=True, text=True, env=env).stdout.strip(); port = re.search(r'^port (\d+)', truth, re.M)[1]
    return subprocess.run(['curl', '-sk', '-X', 'POST', '-H', 'host: discord.com', '-H', f'authorization: {token}', '-H', f'x-discord-timezone: {zone}', f'https://127.0.0.1:{port}/api/v9/test/{which}'], env=env, capture_output=True, text=True).stdout

class Dc:
    def __init__(self, more):
        self.seen = b''; self.pid, self.fd = pty.fork()
        if self.pid == 0: os.chdir(here); os.execvpe('./demo', ['./demo'], more)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 130, 0, 0))
    def wait(self, seconds, what=None):
        end = time.time() + seconds; self.seen = b'' if what else self.seen
        while time.time() < end:
            if select.select([self.fd], [], [], 0.05)[0]:
                try: self.seen += os.read(self.fd, 65536)
                except OSError: raise SystemExit('dc ended: ' + self.seen[-600:].decode('utf8', 'replace'))
            if what and what in self.seen: return True
        return not what
    def type(self, text): os.write(self.fd, text)

def ogg(packets, path):
    """Opus packets as a file that ffmpeg reads."""
    table = [0] * 256
    for i in range(256):
        r = i << 24
        for _ in range(8): r = ((r << 1) ^ 0x04c11db7 if r & 0x80000000 else r << 1) & 0xffffffff
        table[i] = r
    def page(kind, at, number, body):
        laces = bytes([255] * (len(body) // 255) + [len(body) % 255]); h = b'OggS\0' + bytes([kind]) + struct.pack('<qIII', at, 1, number, 0) + bytes([len(laces)]) + laces
        c = 0
        for b in h + body: c = ((c << 8) ^ table[(c >> 24) ^ b]) & 0xffffffff
        return h[:22] + struct.pack('<I', c) + h[26:] + body
    with open(path, 'wb') as f:
        f.write(page(2, 0, 0, b'OpusHead\1\2' + struct.pack('<HIhB', 0, RATE, 0, 0))); f.write(page(0, 0, 1, b'OpusTags' + struct.pack('<I', 2) + b'dc' + struct.pack('<I', 0)))
        for i, p in enumerate(packets): f.write(page(4 if i == len(packets) - 1 else 0, (i + 1) * 960, i + 2, p))
def rest(x):
    """What is left without the tone of the program."""
    f = np.fft.rfft(x); f[np.abs(np.fft.rfftfreq(len(x), 1 / RATE) - 1000) < 80] = 0; return np.fft.irfft(f, len(x)).astype('f4')
def alike(x, s):
    """How alike s is to the piece of x that is most like it (1: the same)."""
    m = 1 << int(np.ceil(np.log2(len(x) + len(s)))); k = np.fft.irfft(np.fft.rfft(x, m) * np.conj(np.fft.rfft(s, m)), m)[: len(x) - len(s) + 1]
    c = np.cumsum(np.r_[0, x.astype('f8') ** 2]); e = np.maximum(c[len(s):] - c[: len(k)], (s ** 2).sum() / 100); return float((k / np.sqrt((s.astype('f8') ** 2).sum() * e)).max())

signal.signal(signal.SIGTERM, lambda *_: sys.exit(1)); dc = None
try:
    start('pipewire'); until(lambda: 'core.name' in ask('pw-cli', 'info', '0'), 'the sound server did not start')
    start('wireplumber', '-p', 'policy'); start('pipewire-pulse'); until(lambda: os.path.exists(f'{run}/pulse/native'), 'no PulseAudio')
    ask('pw-cli', 'create-node', 'adapter', '{ factory.name=support.null-audio-sink node.name=speakers node.description=Speakers media.class=Audio/Sink object.linger=true audio.position=[FL FR] audio.rate=48000 }')
    until(lambda: 'speakers' in ask('pw-cli', 'ls', 'Node'), 'no speakers')
    subprocess.run(['dwm', 'start', screen], check=True, stdout=subprocess.DEVNULL); display = subprocess.run(['dwm', '-e', screen, 'display'], capture_output=True, text=True).stdout.split()[-1]
    if not re.match(r':\d+', display) or display.split('.')[0] == os.environ.get('DISPLAY', ':0').split('.')[0]: raise SystemExit(f'no nested screen: {display}')
    subprocess.run(['dwm', '-e', screen, 'run', '--', 'st', '-e', 'sh', '-c', 'while :; do date +%s.%N; seq 1 30 | tr "\\n" " "; sleep 0.05; done'], stdout=subprocess.DEVNULL)
    dc = Dc(dict(own, DISPLAY=display, DC_SHOW='', DC_SHOWN=f'{home}/got', DC_DEMO_NAME=name, DC_DEMO_SOUND='1', TERM='xterm-256color'))
    if not dc.wait(400, b'Online'): raise SystemExit('dc did not come up')
    dc.wait(1); trick('rings'); dc.wait(1.5)
    for col in range(60, 112, 2):               # somewhere there is "Answer"
        dc.type(b'\x1b[<0;%d;40M\x1b[<0;%d;40m' % (col, col)); time.sleep(0.02)
    dc.wait(3); dc.type(b'/stream\r')
    check(dc.wait(15, b'LIVE'), 'it did not begin: ' + dc.seen[-300:].decode('utf8', 'replace')); began = time.time()
    out = start('pw-cat', '-r', '--target', 'speakers', '-P', '{ stream.capture.sink=true }', '--raw', '--format', 'f32', '--rate', str(RATE), '--channels', '2', f'{home}/out.f32')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=6', '-af', 'volume=2', '-ac', '2', f'{home}/tone.wav'], check=True)
    dc.wait(2); player = start('pw-play', f'{home}/tone.wav'); dc.wait(4)
    links = ask('pw-link', '-l'); open(f'{home}/links.txt', 'w').write(links + ask('pw-cli', 'ls', 'Node'))
    joined = re.findall(r'^dc-stream-\d+:input_F[LR]\n((?:  \|<- .*\n)*)', links, re.M); check(len(joined) == 2 and all(re.fullmatch(r'  \|<- pw-play:output_F[LR]\n', j) for j in joined), f'what is recorded: {joined}'); played = re.search(r'^speakers:playback_FL\n((?:  \|<- .*\n)*)', links, re.M); played = [w for w in re.findall(r'<- (.*):', played[1] if played else '') if w != 'pw-play']; print('  dc plays as', played); check(len(played) == 1, 'the call is not played')
    subprocess.run(['dwm', '-e', screen, 'screenshot', '-o', f'{home}/was.png'], stdout=subprocess.DEVNULL); dc.wait(10)         # who talks there pauses for 6 s, and has to be heard
    out.send_signal(signal.SIGINT); told = trick('decodes'); print(' ', told); dc.type(b'/stream\r'); dc.wait(1); left = ask('pw-cli', 'ls', 'Node')
    check('wrong 0' in told and re.search(r'pictures (\d+), .*decoded \1,', told), 'what arrives'); check('dc-stream' not in left, 'the recorder is still there')
    raw = open(f'{home}/got.opus', 'rb').read() if os.path.exists(f'{home}/got.opus') else b''; packets = []; at = 0
    while at < len(raw): n = struct.unpack('>H', raw[at + 4: at + 6])[0]; packets.append(raw[at + 6: at + 6 + n]); at += 6 + n
    check(len(packets) > 200, f'only {len(packets)} packets of sound')
    if len(packets) < 100: raise SystemExit(1)
    ogg(packets, f'{home}/got.ogg'); pcm = subprocess.run(['ffmpeg', '-v', 'error', '-i', f'{home}/got.ogg', '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'], capture_output=True).stdout
    got = np.frombuffer(pcm, dtype='<f4'); heard = np.frombuffer(open(f'{home}/out.f32', 'rb').read()[:-4096], dtype='<f4'); heard = heard[: len(heard) // 2 * 2].reshape(-1, 2).mean(1)
    tone = np.convolve((got - rest(got)) ** 2, np.ones(4800) / 4800, 'same')[::4800]; words, out_of = rest(heard), rest(got)
    pieces = [words[i: i + RATE // 2] for i in range(0, len(words) - RATE // 2, RATE // 2)]; pieces = [p for p in pieces if (p ** 2).mean() > 5e-4]; most = max((alike(out_of, p) for p in pieces), default=0)
    print(f'  the program is heard for {(tone > 1e-3).sum() / 10:.1f} s; of {len(pieces)} pieces of the call from the speakers, the one most like something in the stream is {most:.2f} alike')
    check((tone > 1e-3).sum() > 40, 'the program is not heard'); check(len(pieces) > 3, 'the call was hardly heard here, so this proves nothing'); check(most < 0.5, 'the call is in the sound of the stream')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-sseof', '-1', '-f', 'h264', '-i', f'{home}/got.h264', '-frames:v', '1', f'{home}/seen.png'])
    if not os.path.exists(f'{home}/seen.png'): subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'h264', '-i', f'{home}/got.h264', '-update', '1', f'{home}/seen.png'])
    r = subprocess.run(['ffmpeg', '-hide_banner', '-i', f'{home}/seen.png', '-i', f'{home}/was.png', '-lavfi', '[1:v][0:v]scale=rw:rh[b];[0:v][b]ssim', '-f', 'null', '-'], capture_output=True, text=True).stderr; like = re.search(r'All:([\d.]+)', r)
    print('  like the screen:', like and like[1]); check(like and float(like[1]) > 0.5, 'the picture is not of that screen')
finally:
    if dc:
        try: os.kill(dc.pid, signal.SIGTERM)
        except OSError: pass
    for p in reversed(started): p.kill(); p.wait()
    subprocess.run(['dwm', 'stop', screen], stdout=subprocess.DEVNULL); shutil.rmtree(run, ignore_errors=True)
print(f'show: {right} right, {wrong} wrong'); sys.exit(wrong != 0)
