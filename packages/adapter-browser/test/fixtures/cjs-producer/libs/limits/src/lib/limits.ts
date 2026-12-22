/** A CommonJS lib of the producer's own, reached through a tsconfig path and an extensionless `export *`. */
export const MAX_FRAMES = 40;
export const tooMany = (frames: number) => frames > MAX_FRAMES;
