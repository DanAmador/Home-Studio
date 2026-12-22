// The one WAV reader and writer (leans-on-packages 451): 16-bit PCM WAV files, the shared 16 kHz sound the prep's audio
// step makes and the pieces the engine writes. The engine's media module and the prep modules import it, so reading our
// own sound never needs ffmpeg. Plain JS, so a prep module runs it with node alone.

/** A WAV's format and where its samples are, from its first bytes (a few KB is enough): null when it isn't a WAV. */
export function wavFormat(buffer, fileSize = buffer.length) {
  if (buffer.length < 12 || buffer.toString("latin1", 0, 4) !== "RIFF" || buffer.toString("latin1", 8, 12) !== "WAVE") return null;
  let at = 12;
  let format = null;
  while (at + 8 <= buffer.length) {
    const id = buffer.toString("latin1", at, at + 4);
    const size = buffer.readUInt32LE(at + 4);
    if (id === "fmt " && at + 24 <= buffer.length) format = { tag: buffer.readUInt16LE(at + 8), channels: buffer.readUInt16LE(at + 10), rate: buffer.readUInt32LE(at + 12), bits: buffer.readUInt16LE(at + 22) };
    if (id === "data") {
      if (!format) return null;
      // A streamed WAV can say 0 or 0xFFFFFFFF for its length: it runs to the end of the file.
      const end = size === 0 || at + 8 + size > fileSize ? fileSize : at + 8 + size;
      return { ...format, data: at + 8, end };
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/** Whether a WAV is 16-bit PCM mono at `rate`: the only kind read here. */
export const isPlainWav = (format, rate) => Boolean(format) && format.tag === 1 && format.channels === 1 && format.bits === 16 && (rate === undefined || format.rate === rate);

/** A 16-bit mono WAV's samples as floats in [-1, 1], `from` seconds in for `length` seconds (all unless said). Throws on any other kind. */
export function wavSamples(buffer, rate, from = 0, length) {
  const format = wavFormat(buffer);
  if (!format) throw new Error("The audio is not a WAV file, or it has no data chunk.");
  if (!isPlainWav(format, rate)) throw new Error(`The audio must be ${rate ? `${rate / 1000} kHz ` : ""}mono 16-bit PCM, and it is ${JSON.stringify({ tag: format.tag, channels: format.channels, rate: format.rate, bits: format.bits })}.`);
  const total = Math.floor((format.end - format.data) / 2);
  const first = Math.min(total, Math.max(0, Math.round(from * format.rate)));
  const last = length === undefined ? total : Math.min(total, first + Math.max(0, Math.round(length * format.rate)));
  const out = new Float32Array(last - first);
  for (let i = 0; i < out.length; i++) out[i] = buffer.readInt16LE(format.data + (first + i) * 2) / 32768;
  return out;
}

/** Samples as a 16-bit mono WAV file's bytes. */
export function wavBytes(samples, rate) {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return bytes;
}
