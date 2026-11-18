import { Assembler, type Ingest, type TransferAssembler } from './assembler';
import { FountainAssembler } from './fountainAssembler';
import type { AnyFrame } from './frames';

/** Pick the assembler that matches the first frame seen (QRT2 = fountain, otherwise QRT1). */
export const newAssembler = (first: AnyFrame): TransferAssembler =>
  first.kind === 'H2' || first.kind === 'C' ? new FountainAssembler() : new Assembler();

/** Frames worth saving for resume: anything that added information. Duplicates and foreign frames add none. */
export const isSaveable = (outcome: Ingest): boolean => outcome === 'new' || outcome === 'header' || outcome === 'pending';
