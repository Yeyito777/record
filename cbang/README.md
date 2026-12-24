# dc in C!

The rewrite of Record in [C!](https://github.com/Yeyito777/cbang), the owner's language. The TypeScript in `../src` is the dc in use until this one replaces it, and what says how things should look and behave.

- `./dc`: runs it on the real account; `./dc --look` too, but changes nothing on Discord. `./demo`: runs it on a fake Discord, nothing real in it; `./demo --nested NAME` in st on a nested screen.
- `./test [NAME...]`: the tests, all at once. `./test internet` asks real sites and is left out unless named.
- `changeable/lib/`: what Discord's protocols and the terminal need and C! does not have. Each file starts with how to use it.
  Network: `inflate hash aead x25519 signature certificate tls http websocket json`. Calls: `aes gcm wire hpke mls`, and `quiet` against noise. Voice messages: `ogg`. (Held, Space in the empty prompt in normal mode records one; let go or with any other key it is sent, and Escape throws it away.) WhatsApp: `aes gcm xeddsa`. Terminal: `width screen keys`. Local time: `zone`.
- `changeable/discord/`: Discord without a screen. `model` is what we know, `discord` what can be asked for.
  Calls: `phone` is the call we are in, `rtc` the lines to voice servers, `dave` the encryption between callers, `sound` what is heard and said, `tunes` the sounds of a call. Streams: `stream` is the one we watch, `frames` puts its pictures together.
  Our own stream: `show` asks for it, `capture` has what ffmpeg and PipeWire give (`assets/show.sh`), `film` sends it. The tests and the demo show a made-up picture; `tests/show.py` streams a real screen, a nested one with a sound server of its own.
  `tests/two` has two copies of dc in one call, with nobody simulated but a guest: `tests/two/serve.ts` says what happens, `tests/lib-room.ts` passes on what they say. `ears` is the microphone and the speakers, which that test replaces by tones, and `tests/voicenote` by a made-up microphone. `./test` and `./demo` set SDL's dummy drivers besides.
  Other chat services: `services` is where WhatsApp and Instagram plug in, and says how. Their chats and messages are kept and shown like Discord's; `tests/services` has a made-up one.
- `changeable/whatsapp/`: WhatsApp without a screen. `cable` is the connection: linking, joining, coming back. It is made of `nodes` (what is said, `assets/whatsapp-tokens.txt` by `tools/tokens`), `noise` (its encryption) and `linked` (which device we are); `keep` has on disk what must not be lost, `proto` reads and writes protobufs, `signal*` encrypts between devices: `signal` has our keys and who is who, `signal_sessions` is with one device, `signal_groups` in groups, `signal_sync` between the account's own devices (app state), `signal_media` for files.
  `chats_store*` keeps chats, people and messages, `chats_messages*` receives and sends; `chats_lists` has which chats there are and how they stand, with groups and pictures, `chats_history` takes the history the phone sends and asks it for more (300 messages back in the chat that is open, and what is missing after the newest), `chats_state` is told what other devices do (names, pins, mutes, archive, read) and tells them of mutes. A chat pinned in WhatsApp is above those pinned here until it is moved or unpinned here.
  `tests/lib-whatsapp.ts` is a fake WhatsApp made of baileys' own code; `tests/wire` tells it the same story with the current client and compares what both said. No test and no demo speaks to the real one. In `tests/lists` a phone and a server made of it (`tests/lib-whatsapp-lists.ts`) tell a story, and dc's lists have to follow; with `LISTS_BIG=600` they send 60,000 messages instead. In `tests/signal` everybody else is baileys and libsignal; `SIGNAL_PARTS`, `SIGNAL_SEED` and `SIGNAL_ROUNDS` say which part, which chances and how long.
- `changeable/whatsapp_ui/`: WhatsApp as one of the `services`, and the window with the QR code.
- `changeable/instagram/`: Instagram as one of the `services`. `line` asks its web page's questions, one each 250 ms at most, and knows what a refusal means and where the questions' numbers and the tokens are; `read` makes messages of what it answers, `chats` the chats; `instagram` says what is asked when (every 30 s, and what is opened), `send` sends, reacts and says what was read, `login` takes cookies, `kept` has it all on disk under `instagram/` in the data directory (session, numbers and mutes of the current client are taken over the first time).
  `tests/lib-instagram.ts` is a fake Instagram with the current client's demo chats. It complains of whatever that client would have said otherwise; `tests/instagram` ends with none. No test and no demo speaks to the real one.
- `changeable/ui/`: the screen. `app` puts the parts together and starts with how they meet.
- `changeable/assets/roots.bin`: the trusted roots, written by `tools/roots`. `quiet.bin`: the weights of RNNoise, from the crate nnnoiseless, under the licence in `quiet-licence.txt`. `lib/widthtable.cbang` is written by `tools/widths`, `sounds.bin` by `tools/sounds.ts` from `../assets/sounds`.

## The parts of the screen

| Part | Files in `changeable/ui/` | What it stands for in `../src` |
|---|---|---|
| Messages | `chat*`, `rich*` | `timeline embeds embedlayout markdown/ messageparts history* linkhint typing`, polls, stickers, threads, pins |
| Sides | `side*`, `members*`, `actions*` | `sidebar memberlist notifications serveractions channels startingstate`, voice members, folders, pins, mutes |
| Prompt | `prompt*`, `editor*`, `commands*`, `complete*`, `shortcuts`, `voicenote` | `editor* autocomplete commands servercommands actions prompt* reactionprompt quickreactions emojis keybinds voice-message*` |
| Calls | `calls` | `voice/`, `watchstream/`: the call and the stream in the status line, who is there, volumes, commands |
| Pictures | `pictures*`, `viewer*`, `open*`, `uploads*` | `terminalimage inlineimage* customemoji sidebaricons gifplayer video* imagemodal imageclipboard terminalclipboard openable discordmedia` |

`app`, `theme`, `config`, `status`, `lib/` and `discord/` belong to everyone: keep changes there small and to the point, and push them early.

## Trying calls and streams

In the demo, `curl -sk -X POST -H "authorization: $(cat DIR/changeable/assets/token.txt)" https://127.0.0.1:PORT/api/v9/test/TRICK` has the fake Discord do something; `tricks` in `tests/discord/serve.ts` lists what: `rings`, `comes`, `goes`, `moves`, `shows` (somebody shows their screen), `leaky` (packets get lost), ... `DC_DEMO_CLIP=1920x1080,60,8000,8` says what is shown (size, pictures a second, kbit/s, seconds). Calls in it are silent, and `DC_DEMO_SOUND=1` uses this computer's speakers and microphone: only for a sound server of its own, as `tests/hear.py` starts one, which listens to a whole call.

Instagram in the demo is logged in. `ig-says`, `ig-reacts`, `ig-down`, `ig-refuses`, `ig-stranger` (the session is over), ... in `tricks` have it do something.

WhatsApp in the demo: `/login whatsapp` shows a code; `zbarimg -q --raw SCREENSHOT` reads it, and posting that to `https://127.0.0.1:WAPORT/test/scan` is the phone scanning it (WAPORT is in `DIR/changeable/assets/whatsapp.txt`). `/test/cut`, `/test/replace` and `/test/unlink` cut the connection, take it over and throw the device out; `/test/incoming` has somebody write. The phone sends the newest 40 messages of each chat and has older ones when asked.

## Things to know about C!

`~/Workspace/active-development/cbang/LANGUAGE.md` is the reference, with `COLLECTIONS.md`, `MODULES.md`, `TASKS.md`. What bites:

- Names: `in` and `depth` are reserved. A parameter or local may not share its name with any global or constant in the whole program, so keep state inside a `module`. `error` is a keyword.
- Every call to a function of ours, every index that is not constant and every use of a handle needs `try` or `catch`, also inside call arguments and `print(...)`. `(int)(try h.x)`, `((try x) & y)`. A statement with a `catch` block takes no `try`.
- No pointers and no function values: a registry (MODULES.md) is how many modules answer to one call. Arrays are passed as views; views cannot be kept or returned, `T x[*]` can only be a global and cannot be passed, and `?:` of two arrays cannot be passed either.
- No `const` locals, no initial value for a `byte` local array (`copy(a, "text")`), `(byte)` around an `int` that goes into a byte, enums have no `<`.
- Fixed arrays hold 16,777,216 elements at most, over all dimensions. A struct as a parameter or local is copied; big buffers are globals.
- A tick may take about 20 million loop steps. What can be long is spread over ticks (see `ready.cbang`).
- Without a terminal or window `time_ms()` counts ticks; `./test` runs those that have a server with `--fps 1000`, which keeps real time.
- `print` goes to `binary/terminal.log` when dc runs in a terminal. An Error in a part shows there and at the bottom of the screen.
- Every build goes through `tools/build` (`./test` and `./demo` do it themselves): the computer is shared, so only four run at once.
- `tools/build tools/cbang apply DIR` puts changed code into a running dc without losing anything. `tools/cbang errors DIR` and `tools/cbang perf DIR` tell how it is doing, `tools/cbang dump DIR Module::name` what is in it. On the real account never the bare `cbang` for that: only `tools/cbang` hides the tokens, and name what you want to see instead of dumping everything.
