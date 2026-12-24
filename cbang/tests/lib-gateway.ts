// What Discord's gateway sends, as one deflated stream per connection. Now and then a message comes in two.
import { constants, deflateRawSync } from "node:zlib";

export function packed(ws: { send(data: Uint8Array): unknown }): (payload: unknown) => void {
  let said = Buffer.alloc(0), n = 0;           // the last 32 KB: what a message may point back to
  return (payload) => {
    const plain = Buffer.from(JSON.stringify(payload));
    const body = deflateRawSync(plain, { finishFlush: constants.Z_SYNC_FLUSH, ...(said.length > 0 ? { dictionary: said } : {}) });
    const bytes = n++ === 0 ? Buffer.concat([Buffer.from([0x78, 0x9c]), body]) : body;
    said = Buffer.concat([said, plain]).subarray(-32768);
    const half = n % 3 === 0 ? bytes.length >> 1 : 0;
    if (half > 0) ws.send(bytes.subarray(0, half));
    ws.send(bytes.subarray(half));
  };
}
