import { type Frame, MAGIC, SEP, parseFrame } from './protocol';
import { type Frame2, MAGIC2, parseFrame2 } from './protocol2';

export type AnyFrame = Frame | Frame2;

/** null = not ours; 'corrupt' = ours but damaged. */
export function parseAny(text: string): AnyFrame | 'corrupt' | null {
  if (text.startsWith(MAGIC + SEP)) return parseFrame(text);
  if (text.startsWith(MAGIC2 + SEP)) return parseFrame2(text);
  return null;
}
