import { describe, expect, it } from 'vitest';

import {
  planPrintStep,
  selectJustifiable,
  type ParagraphInfo,
  type PrintSignal,
} from '../src/lib/essay-justify-plan';

function paragraph(overrides: Partial<ParagraphInfo> & { index: number }): ParagraphInfo {
  return { isSignature: false, enhanced: false, ...overrides };
}

describe('selectJustifiable', () => {
  it('enhances every essay paragraph, drop-cap opener included', () => {
    const paras = [paragraph({ index: 0 }), paragraph({ index: 1 })];
    expect(selectJustifiable(paras)).toEqual([0, 1]);
  });

  it('enhances a column-straddling paragraph (justif 0.6 measures it per column)', () => {
    const paras = [paragraph({ index: 0 }), paragraph({ index: 1 }), paragraph({ index: 2 })];
    expect(selectJustifiable(paras)).toEqual([0, 1, 2]);
  });

  it('excludes the PUBLIUS signature', () => {
    const paras = [
      paragraph({ index: 0 }),
      paragraph({ index: 1 }),
      paragraph({ index: 2, isSignature: true }),
    ];
    expect(selectJustifiable(paras)).toEqual([0, 1]);
  });

  it('excludes paragraphs enhanced by an earlier pass', () => {
    const paras = [
      paragraph({ index: 0, enhanced: true }),
      paragraph({ index: 1, enhanced: true }),
      paragraph({ index: 2 }),
    ];
    expect(selectJustifiable(paras)).toEqual([2]);
  });

  it('returns no indexes for an empty essay', () => {
    expect(selectJustifiable([])).toEqual([]);
  });
});

describe('planPrintStep', () => {
  /** Runs signals through the planner the way the page delivers them. */
  function run(signals: [PrintSignal, boolean][]) {
    let printing = false;
    return signals.map(([signal, printMediaMatches]) => {
      const step = planPrintStep(signal, { printing, printMediaMatches });
      printing = step.printing;
      return step.action;
    });
  }

  it('sets the essay for the page in Chrome order and restores the screen once', () => {
    // Chrome: beforeprint under screen media, then the print media change,
    // then afterprint and the media change back.
    expect(
      run([
        ['beforeprint', false],
        ['print-media-on', true],
        ['afterprint', false],
        ['print-media-off', false],
      ])
    ).toEqual(['clear', 'layout-for-print', 'restore-screen', 'none']);
  });

  it('lays out for print at beforeprint when print media already applies', () => {
    expect(run([['beforeprint', true]])).toEqual(['layout-for-print']);
  });

  it('keeps the native baseline when no print media change follows beforeprint', () => {
    // Firefox prints a static clone: beforeprint is the last chance, and a
    // native-justified printout beats justif lines set for the screen.
    expect(
      run([
        ['beforeprint', false],
        ['afterprint', false],
      ])
    ).toEqual(['clear', 'restore-screen']);
  });

  it('handles a print media change with no print events (emulated media)', () => {
    expect(
      run([
        ['print-media-on', true],
        ['print-media-off', false],
      ])
    ).toEqual(['layout-for-print', 'restore-screen']);
  });

  it('waits for the media change when afterprint arrives under print media', () => {
    expect(
      run([
        ['print-media-on', true],
        ['afterprint', true],
        ['print-media-off', false],
      ])
    ).toEqual(['layout-for-print', 'none', 'restore-screen']);
  });

  it('ignores stray end-of-print signals when not printing', () => {
    expect(
      run([
        ['afterprint', false],
        ['print-media-off', false],
      ])
    ).toEqual(['none', 'none']);
  });

  it('sets the essay again for each print in a row', () => {
    const once: [PrintSignal, boolean][] = [
      ['beforeprint', false],
      ['print-media-on', true],
      ['afterprint', false],
      ['print-media-off', false],
    ];
    expect(run([...once, ...once])).toEqual([
      'clear',
      'layout-for-print',
      'restore-screen',
      'none',
      'clear',
      'layout-for-print',
      'restore-screen',
      'none',
    ]);
  });
});
