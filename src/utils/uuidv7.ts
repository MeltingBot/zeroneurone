/**
 * UUID version 7 (RFC 9562): 48 bits of Unix time in ms, then 74 random bits, with the variant and version
 * bits. Made by one generator, they rise strictly in the order they are made, as text too (lower-case hex):
 * within one millisecond, the 12 bits after the version count up (rand_a, RFC 9562 method 1), and a
 * generator that has used them all, or whose clock went back, borrows the next millisecond. Rows given
 * ids in the order of an import are then stored side by side: a base finds them in few places.
 */
export function uuidv7Generator(now: () => number = Date.now): () => string {
  let lastMs = -1;
  let counter = 0;
  const rand = new Uint8Array(8);
  return () => {
    let ms = Math.max(0, Math.floor(now()));
    if (ms <= lastMs) {
      // Same millisecond (or a clock gone back): the next count, or the next millisecond once they are all used
      ms = lastMs;
      counter++;
      if (counter > 0xfff) {
        ms++;
        counter = 0;
      }
    } else counter = 0;
    lastMs = ms;
    crypto.getRandomValues(rand);
    const hex = (n: number, width: number) => n.toString(16).padStart(width, '0');
    const time = hex(ms, 12).slice(-12);
    // version 7, then the 12-bit count
    const a = hex(0x7000 | counter, 4);
    // variant 10, then 62 random bits
    const b = hex(0x8000 | (((rand[0]! << 8) | rand[1]!) & 0x3fff), 4);
    let tail = '';
    for (let i = 2; i < 8; i++) tail += hex(rand[i]!, 2);
    return `${time.slice(0, 8)}-${time.slice(8, 12)}-${a}-${b}-${tail}`;
  };
}
