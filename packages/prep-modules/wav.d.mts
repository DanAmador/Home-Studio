export interface WavFormat {
  tag: number;
  channels: number;
  rate: number;
  bits: number;
  /** Where the samples start and end, in bytes. */
  data: number;
  end: number;
}
export function wavFormat(buffer: Buffer, fileSize?: number): WavFormat | null;
export function isPlainWav(format: WavFormat | null, rate?: number): boolean;
export function wavSamples(buffer: Buffer, rate?: number, from?: number, length?: number): Float32Array;
export function wavBytes(samples: Float32Array, rate: number): Buffer;
