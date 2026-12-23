# dc in C!

The rewrite of Record in [C!](https://github.com/Yeyito777/cbang), the owner's language. The TypeScript in `../src` is the dc in use until this one replaces it.

- `changeable/lib/`: what Discord's protocols need and C! does not have. Each file starts with how to use it.
  `inflate`, `hash`, `aead`, `x25519`, `signature`, `certificate`, `tls`, `http`, `websocket`, `json`.
- `changeable/lib/system.cbang`: stand-ins for secure random bytes and UTC time, until C!'s floor has them.
- `changeable/assets/roots.bin`: the trusted roots, written by `tools/roots`.
- `./test`: every test, against Python's answers and local servers. `./test internet` asks real sites.
