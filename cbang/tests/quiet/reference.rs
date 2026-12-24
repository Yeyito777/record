// How clean.xz was made; not part of the test, which needs no Rust. With nnnoiseless = "=0.5.2":
// `make DIR`, this program on DIR/heard.raw and clean.raw, then `xz -9e clean.raw` as clean.xz.
// For every 480 samples: what the crate gives, as 16-bit samples, then the chance of a voice, 0 to 32767.
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let heard: Vec<f32> = std::fs::read(&a[1]).unwrap().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32).collect();
    let mut state = nnnoiseless::DenoiseState::new();
    let (mut frame, mut out) = ([0f32; 480], Vec::new());
    for f in heard.chunks_exact(480) {
        let voice = state.process_frame(&mut frame, f);
        for x in frame { out.extend((x.round() as i16).to_le_bytes()); }
        out.extend(((voice * 32767.0).round() as i16).to_le_bytes());
    }
    std::fs::write(&a[2], out).unwrap();
}
