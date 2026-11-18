/**
 * Fixed QR mask pattern. Letting the encoder score all 8 masks per frame costs ~6x the generation time
 * (V40: ~11 ms vs ~1.7 ms), and on dense frames mask 2 is the one it picks most often.
 */
export const QR_MASK = 2;
