import type { SummaryModel } from './model';
import type { FarmerGuide, GuideSection } from './farmer-guide';

/**
 * Decides whether the weather strip fits at the foot of page 1 or goes to the top of page 2.
 *
 * A web page cannot ask "is there room?", so the height is estimated from the amount of text: a
 * rough count of lines per block, in CSS pixels at the print size (12.2 px root, 186 mm wide, so a
 * sheet holds about 1030 px). The numbers were fitted to real reports and rounded up on purpose: a
 * wrong "it fits" would push the strip onto its own sheet, while a wrong "it does not" only moves
 * it to page 2, which has room for it.
 */

/** Height of one A4 sheet inside the 12 mm margins, in the same pixels. */
const SHEET_PX = 1028;
/** Keep this much of the sheet free when the strip is added to page 1. */
const SAFETY = 0.04;

const lines = (text: string, charsPerLine: number): number =>
  Math.max(1, Math.ceil(text.length / charsPerLine));

/** Estimated height of the weather block (heading, strip, note lines). */
export function weatherHeightPx(model: SummaryModel): number {
  const { weather } = model;
  if (!weather.available || weather.days.length === 0) return 70;
  const notes = [weather.irrigationLine ?? '', weather.sprayLine ?? '', ...weather.adviceLines];
  const noteLines = notes.reduce((sum, note) => sum + (note === '' ? 0 : lines(note, 62)), 1);
  // Two columns of notes.
  return 36 + 16 + 112 + Math.ceil(noteLines / 2) * 16 + 10;
}

/** Estimated height of everything on page 1 without the weather block. */
export function page1HeightPx(model: SummaryModel): number {
  const section = 14;
  const heading = 30;
  let height = 140 + 26; // header strip and footer
  const sentences = model.bottomLine.sentences.reduce((sum, s) => sum + lines(s, 80), 0);
  height += section + heading + 30 + 21 * Math.max(2, sentences);

  if (model.doFirst.length === 0) {
    height += section + heading + 50;
  } else {
    height += section + heading;
    for (const item of model.doFirst) {
      const dl = Math.max(lines(item.where, 30), lines(item.why, 28), lines(item.whenLabel, 24));
      height += 26 + 20 * lines(item.action, 58) + 16 * dl + 10;
    }
  }
  if (model.thisWeek.length > 0) {
    height += section + heading + 26;
    for (const item of model.thisWeek) {
      const rows = Math.max(
        lines(item.action, 34),
        lines(item.where, 20),
        lines(item.why, 18),
        lines(item.whenLabel, 12),
      );
      height += 10 + 15 * rows;
    }
  }
  if (model.watch.length > 0) {
    height += section + heading;
    for (const item of model.watch) height += 12 + 17 * lines(item.text, 95);
  }
  return height;
}

/** True when the weather strip can go at the foot of page 1. */
export function weatherFitsPage1(model: SummaryModel): boolean {
  return page1HeightPx(model) + 14 + weatherHeightPx(model) <= SHEET_PX * (1 - SAFETY);
}

/** Estimated height of one guide section (heading and its paragraphs and list items). */
export function guideSectionHeightPx(section: GuideSection): number {
  const body = section.blocks.reduce(
    (sum, block) => sum + 4 + 17 * lines(`${block.lead ?? ''} ${block.text}`, 100),
    0,
  );
  return 14 + 30 + body;
}

/**
 * Splits the farmer guide into sheets: whole sections, in order, as many as fit on each. The first
 * sheet also carries the guide's title; the last one the closing note.
 */
export function guidePages(guide: FarmerGuide): GuideSection[][] {
  const room = SHEET_PX * (1 - SAFETY) - 26;
  const pages: GuideSection[][] = [];
  let current: GuideSection[] = [];
  let used = 50; // title
  for (const section of guide.sections) {
    const height = guideSectionHeightPx(section);
    if (current.length > 0 && used + height > room) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(section);
    used += height;
  }
  if (current.length > 0 && used + 14 + 17 * lines(guide.closing, 100) > room) {
    pages.push(current);
    current = [];
  }
  pages.push(current);
  return pages;
}
