/**
 * Eligibility planning for Gazette justification, kept free of browser
 * imports so it can be unit-tested in isolation.
 *
 * As of justif 0.6.0 the engine measures a paragraph fragmented across a
 * CSS multicolumn break against its individual column width (and keeps a
 * fragmented drop cap in native layout on its own), so straddlers no
 * longer need excluding here. Every essay paragraph is eligible except
 * the PUBLIUS signature, which keeps its end alignment, and a paragraph
 * already enhanced by a previous pass through this layout.
 */

export interface ParagraphInfo {
  /** Position within .essay-body's direct <p> children. Index 0 is the
   * drop-cap opener, enhanced since justif 0.5.1. */
  index: number;
  /** The PUBLIUS signature line keeps its text-align: end. */
  isSignature: boolean;
  /** Already enhanced by an earlier pass this layout. */
  enhanced: boolean;
}

/** Indexes of paragraphs justif may safely enhance this pass. */
export function selectJustifiable(paragraphs: readonly ParagraphInfo[]): number[] {
  return paragraphs
    .filter((p) => !p.isSignature && !p.enhanced)
    .map((p) => p.index);
}

/**
 * Printing. justif's output is specific to the width it was set at:
 * hanging punctuation sits on negative margins and each line ends in a
 * soft break, so when the print stylesheet collapses the columns into one
 * wide measure the old lines run together ("pride,the") unless the
 * paragraphs are set again for the page.
 *
 * Chrome fires `beforeprint` while the screen layout still applies, then
 * reports the print media change once the print layout is in place; DOM
 * changes made synchronously in that change handler reach the printout
 * (a timer or animation frame is too late). An engine that prints a static
 * snapshot taken at `beforeprint` (Firefox clones the document) never sees
 * the media change, so `beforeprint` first drops to the native justify
 * baseline: plainer, but never words glued together.
 */
export type PrintSignal = 'beforeprint' | 'print-media-on' | 'print-media-off' | 'afterprint';

export type PrintAction =
  /** Set the paragraphs again, synchronously, at the printed measure. */
  | 'layout-for-print'
  /** Fall back to the native baseline until the print layout applies. */
  | 'clear'
  /** Printing is over: rebuild the screen layout. */
  | 'restore-screen'
  | 'none';

export interface PrintStep {
  action: PrintAction;
  printing: boolean;
}

export function planPrintStep(
  signal: PrintSignal,
  state: { printing: boolean; printMediaMatches: boolean }
): PrintStep {
  switch (signal) {
    case 'beforeprint':
      return { action: state.printMediaMatches ? 'layout-for-print' : 'clear', printing: true };
    case 'print-media-on':
      return { action: 'layout-for-print', printing: true };
    case 'print-media-off':
    case 'afterprint':
      // Chrome sends afterprint first, media-off second; restore once.
      // An afterprint that arrives while print media still applies would
      // measure the page, so leave the restore to the media change.
      if (!state.printing || state.printMediaMatches) {
        return { action: 'none', printing: state.printing };
      }
      return { action: 'restore-screen', printing: false };
  }
}
