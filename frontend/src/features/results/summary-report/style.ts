import { scaleColours, type PaletteMode } from '@/domain';

/**
 * The stylesheet of the short "Summary and action report": two A4 pages that print one per sheet and
 * read as stacked white sheets on screen. Light and print oriented on purpose (no dark mode). Every
 * size is in `rem` so the print rule can scale the whole page with one number. Fonts are named, never
 * downloaded, so the file stays self-contained.
 *
 * Colour is never the only signal: every rating also has a word and a symbol, every priority has a
 * word and bars. The good / medium / bad colours come from the same palette as the map.
 */

/** Colours of the three ratings and the neutral soil-moisture words, from the chosen palette. */
export function ratingColours(mode: PaletteMode): {
  readonly good: string;
  readonly medium: string;
  readonly bad: string;
} {
  const colours = scaleColours(mode);
  return {
    good: colours[7] ?? '#66bd63',
    medium: colours[3] ?? '#fdae61',
    bad: colours[0] ?? '#a50026',
  };
}

/** Text colour that reads on each rating colour (the symbol sits on it). */
const ON_COLOUR: Readonly<Record<PaletteMode, { good: string; medium: string; bad: string }>> = {
  standard: { good: '#10272b', medium: '#10272b', bad: '#ffffff' },
  colourblind: { good: '#10272b', medium: '#ffffff', bad: '#ffffff' },
};

const FIXED = `
*{box-sizing:border-box}
html{font-size:16px;-webkit-print-color-adjust:exact;print-color-adjust:exact;color-scheme:light}
body{margin:0;background:#e9eff0;color:var(--text);font:1rem/1.42 "Segoe UI",system-ui,-apple-system,Roboto,"Helvetica Neue",Arial,sans-serif}
h1,h2,h3,p,ul,ol,dl,dd,figure{margin:0}
ul,ol{padding:0;list-style:none}
main{display:block}
.page{position:relative;display:flex;flex-direction:column;width:210mm;max-width:100%;min-height:297mm;margin:16px auto;padding:12mm;background:#fff;box-shadow:0 2px 14px rgba(14,42,48,.12)}
.na{color:var(--muted);font-style:italic}
.na b{font-style:normal;font-weight:600}
.sec{margin-top:3.2mm;break-inside:avoid;min-width:0}
.sec.flow{break-inside:auto}
.sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.sec>h2{display:flex;align-items:center;gap:.5rem;margin-bottom:1.8mm;padding-bottom:.8mm;border-bottom:2px solid var(--accent);font-size:1.08rem;line-height:1.3;color:var(--ink)}
.sec>h2 small{margin-left:auto;font-size:.8rem;font-weight:400;color:var(--muted)}
h3{font-size:.95rem;line-height:1.3;color:var(--ink)}

/* header strip */
.masthead{padding:4.5mm 5mm 4mm;border-radius:2mm;background:var(--accent);color:#fff}
.masthead h1{font-size:1.6rem;line-height:1.2;letter-spacing:-.01em}
.masthead .crop{margin-top:.5mm;font-size:1.05rem;font-weight:600}
.masthead .stage{font-size:.85rem;opacity:.95}
.facts{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:2mm 4mm;margin-top:3mm;padding-top:2.5mm;border-top:1px solid rgba(255,255,255,.45)}
.facts dt{font-size:.72rem;letter-spacing:.04em;text-transform:uppercase;opacity:.92}
.facts dd{font-size:.88rem;font-weight:600;line-height:1.3}

/* bottom line */
.bottom{display:grid;grid-template-columns:auto 1fr;gap:4mm;align-items:center;padding:3.5mm 4mm;border:1.5px solid var(--ink);border-radius:2mm;break-inside:avoid}
.status{display:inline-flex;align-items:center;gap:2.5mm;padding:2mm 4mm 2mm 2.5mm;border:2px solid var(--c);border-radius:99px;background:#fff;font-size:1.15rem;font-weight:700;line-height:1.2;color:var(--ink);white-space:nowrap}
.sym{display:inline-grid;place-items:center;flex:none;width:1.6em;height:1.6em;border-radius:50%;background:var(--c);color:var(--on);font-size:.9em;font-weight:800;line-height:1}
.bottom .lines p{font-size:1.1rem;line-height:1.4;color:var(--ink)}
.bottom .lines p+p{margin-top:1mm;font-weight:600}

/* ratings and priority */
.b-good{--c:var(--good);--on:var(--good-on)}
.b-medium{--c:var(--medium);--on:var(--medium-on)}
.b-bad{--c:var(--bad);--on:var(--bad-on)}
.b-dry{--c:#8c5a1a;--on:#fff}
.b-adequate{--c:#c9d6dc;--on:#10272b}
.b-wet{--c:#2f6fa8;--on:#fff}
.b-none{--c:#6d8084;--on:#fff}
.chip{display:inline-flex;align-items:center;gap:1.5mm;padding:.5mm 2.5mm .5mm .8mm;border:1.5px solid var(--c);border-radius:99px;background:#fff;font-size:.85rem;font-weight:600;line-height:1.3;color:var(--ink);white-space:nowrap}
.prio{display:inline-flex;align-items:center;gap:1.5mm;font-size:.85rem;font-weight:700;color:var(--ink);white-space:nowrap}
.bars{display:inline-flex;align-items:flex-end;gap:1px;height:12px}
.bars i{display:block;width:5px;border:1.5px solid var(--ink);border-radius:1px;background:#fff}
.bars i:nth-child(1){height:5px}.bars i:nth-child(2){height:8.5px}.bars i:nth-child(3){height:12px}
.bars i.on{background:var(--ink)}

/* to-do */
.first{display:grid;gap:2.6mm}
.todo{display:grid;grid-template-columns:auto 1fr auto;gap:1.5mm 3.5mm;padding:3mm 3.5mm;border:1.5px solid var(--ink);border-left:2.2mm solid var(--accent);border-radius:1.5mm;break-inside:avoid;background:#fff}
.todo .no{grid-row:1/3;display:grid;place-items:center;width:8mm;height:8mm;border-radius:50%;background:var(--accent);color:#fff;font-size:1rem;font-weight:700}
.todo .act{font-size:1.1rem;font-weight:700;line-height:1.3;color:var(--ink)}
.todo .prio{align-self:start}
.todo dl{grid-column:2/4;display:grid;grid-template-columns:1.35fr 1.15fr 1fr;gap:3mm}
.todo dt,.gloss dt{font-size:.72rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.todo dd{font-size:.88rem;line-height:1.35;color:var(--text)}
.calm{padding:3.5mm 4mm;border:1.5px dashed var(--muted);border-radius:2mm;font-size:1.05rem;color:var(--ink)}
table{width:100%;border-collapse:collapse;font-size:.88rem;line-height:1.35}
caption{padding-bottom:1.5mm;text-align:left;font-size:.8rem;color:var(--muted)}
th,td{padding:1.8mm 2mm;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{border-bottom:2px solid var(--ink);background:var(--soft);font-size:.72rem;letter-spacing:.04em;text-transform:uppercase;color:var(--ink)}
tbody th{font-weight:600;color:var(--ink)}
tr{break-inside:avoid}
.week th[scope=row] .n{display:inline-grid;place-items:center;width:1.5em;height:1.5em;margin-right:1.5mm;border-radius:50%;background:var(--accent);color:#fff;font-size:.8rem;font-weight:700}
.week .c-act{width:34%}.week .c-prio{width:16%}.week .c-when{width:15%}
.watch li{position:relative;padding:1.4mm 0 1.4mm 6mm;border-bottom:1px solid var(--line);font-size:.92rem}
.watch li:before{content:"\\25B2";position:absolute;left:0;top:1.9mm;font-size:.72rem;color:var(--accent)}

/* weather */
.days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:1.8mm}
.day{padding:1.4mm 1mm;border:1px solid var(--muted);border-radius:1.5mm;text-align:center;break-inside:avoid;font-size:.8rem;line-height:1.3}
.day h3{font-size:.8rem;line-height:1.25}
.day .flag{display:block;min-height:1.3em;margin:.4mm 0;font-size:.74rem;font-weight:700;color:var(--ink)}
.wx-key{margin:0 0 1.2mm}
.day .temps{display:block;white-space:nowrap}
.day .hi{font-size:1.1rem;font-weight:700;color:var(--ink)}
.day .lo{color:var(--muted)}
.day .rain{display:block;margin-top:.8mm;color:var(--ink)}
.wx-compact .rainbar{display:none}
.wx-compact .day{padding:1mm .8mm}
.wx-compact .wx-lines{margin-top:1.4mm}
.rainbar{display:block;height:1.6mm;margin:.4mm 1mm .6mm;border:1px solid var(--accent);border-radius:1mm;background:#fff;overflow:hidden}
.rainbar i{display:block;height:100%;background:var(--accent)}
.wx-lines{columns:2;column-gap:5mm;margin-top:2mm;font-size:.82rem;line-height:1.35}
.wx-lines p{break-inside:avoid;margin-bottom:.8mm}
.wx-lines p b{color:var(--ink)}

/* field */
.field{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:5mm;align-items:start}
.scores li{display:grid;grid-template-columns:minmax(0,1fr) auto 24mm;gap:0 2.2mm;align-items:center;padding:.7mm 0;border-bottom:1px solid var(--line);break-inside:avoid}
.scores .nm{font-size:.88rem;line-height:1.25;font-weight:600;color:var(--ink)}
.scores .nm sup{font-size:.7rem;font-weight:400;color:var(--muted)}
.scores-note{margin-top:.8mm;font-size:.68rem;line-height:1.25;color:var(--muted)}
.scores .meter{display:flex;align-items:center;gap:1.5mm}
.track{flex:1;height:2.2mm;border:1px solid var(--muted);border-radius:1.5mm;background:#fff;overflow:hidden}
.track i{display:block;height:100%;background:var(--c)}
.scores .val{min-width:2.2em;font-size:.8rem;font-variant-numeric:tabular-nums;color:var(--muted);text-align:right}
.finds{margin-top:2.5mm}
.finds li{padding:1.2mm 0;border-bottom:1px solid var(--line);font-size:.8rem;line-height:1.26;break-inside:avoid}
.finds .chip{margin-right:1mm;font-size:.78rem}
.field-map{display:block;width:100%;max-width:68mm;height:auto;border:1px solid var(--line);border-radius:1.5mm;background:#f3f7f7}
.map-img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:1.5mm}
.cap{margin-top:1mm;font-size:.74rem;color:var(--muted)}
.legend{display:grid;grid-template-columns:1fr 1fr;gap:.8mm 2mm;margin-top:2mm;font-size:.76rem;line-height:1.25}
.legend li{display:flex;align-items:center;gap:1.8mm}
.sw{display:inline-grid;place-items:center;flex:none;width:5mm;height:5mm;border:1px solid rgba(14,42,48,.4);border-radius:1mm;font-size:.8rem;font-weight:800;line-height:1}
.zones{margin-top:2mm;font-size:.76rem;line-height:1.3}
.zones th,.zones td{padding:.9mm 1.5mm}
.zones .let{display:inline-grid;place-items:center;width:1.5em;height:1.5em;border:1.5px solid var(--ink);border-radius:50%;background:#fff;font-weight:800;color:var(--ink)}
.zones .fl{display:inline-block;margin-right:1.6mm;white-space:nowrap}

/* lower page 2 */
.duo{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:5mm;margin-top:0}
.duo>.sec{margin-top:3.2mm}
.conf-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:5mm;align-items:start}
.conf-body .disc{margin-top:0;font-size:.76rem}
.gaps li.more{color:var(--muted);font-style:italic}
.gaps li{padding:.7mm 0 .7mm 4mm;position:relative;font-size:.84rem;line-height:1.3}
.gaps li:before{content:"\\2013";position:absolute;left:0;color:var(--muted)}
.conf-body p,.next p{font-size:.86rem;line-height:1.35}
.conf .chip{margin-right:1mm}
.conf .lim,.conf .method{margin-top:.8mm;font-size:.74rem;line-height:1.3;color:var(--muted)}
.next .when{font-weight:700;color:var(--ink)}
.g-title{font-size:1.4rem;line-height:1.2;color:var(--ink)}
.guide{font-size:.86rem;line-height:1.36}
.guide p+p,.guide p+ul,.guide p+ol,.guide ul+p,.guide ol+p{margin-top:1mm}
.guide ul,.guide ol{margin:.6mm 0 0 4.5mm}
.guide ul{list-style:disc}
.guide ol{list-style:decimal}
.guide li{margin-top:.5mm}
.guide b{color:var(--ink)}
.g-close{margin-top:3.2mm}
.small-print{margin-top:3mm;padding-top:1.6mm;border-top:1px solid var(--line);color:var(--muted)}
.small-print h2{margin-bottom:.8mm;font-size:.7rem;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
.gloss{columns:3;column-gap:5mm;font-size:.64rem;line-height:1.24}
.gloss div{break-inside:avoid;margin-bottom:.5mm}
.gloss dt{display:inline;font-size:.64rem;letter-spacing:0;text-transform:none}
.gloss dt:after{content:": "}
.gloss dd{display:inline}
.disc{margin-top:2.5mm;padding:1.6mm 2.6mm;border-left:1.6mm solid var(--accent);background:var(--soft);font-size:.74rem;line-height:1.4;color:var(--ink);break-inside:avoid}
.foot{display:flex;justify-content:space-between;gap:4mm;margin-top:auto;padding-top:2mm;border-top:1px solid var(--line);font-size:.75rem;color:var(--muted)}
.page>.foot{margin-top:auto}
.spacer{flex:1 1 0;min-height:4mm}

/* phones */
@media (max-width:700px){
.page{padding:16px;margin:0 0 12px;min-height:0;box-shadow:none}
.facts{grid-template-columns:repeat(2,minmax(0,1fr))}
.bottom,.field,.duo,.conf-body{grid-template-columns:1fr}
.wx-lines{columns:1}
.todo dl{grid-template-columns:1fr}
.days{grid-template-columns:repeat(4,minmax(0,1fr))}
.gloss{columns:1}
.table-wrap{overflow-x:auto}
.week{min-width:34rem}
}

/* print: one sheet per page, 12 mm margins from @page */
@page{size:A4;margin:12mm}
@media print{
html{font-size:12.2px}
body{background:#fff}
.page{width:auto;max-width:none;min-height:272mm;margin:0;padding:0;box-shadow:none}
.page+.page,.page-break{break-before:page;page-break-before:always}
.masthead,.chip,.sym,.bars i,.track i,.rainbar i,.todo .no,.sw{-webkit-print-color-adjust:exact;print-color-adjust:exact}
h2{break-after:avoid}
}
`;

/** The full stylesheet, with the rating colours of the palette mode filled in. */
export function summaryStyle(mode: PaletteMode = 'standard'): string {
  const c = ratingColours(mode);
  const on = ON_COLOUR[mode];
  return (
    `:root{--ink:#10272b;--text:#1f3438;--muted:#4b6166;--line:#d3dedf;--soft:#f1f6f6;--accent:#0a6475;` +
    `--good:${c.good};--medium:${c.medium};--bad:${c.bad};` +
    `--good-on:${on.good};--medium-on:${on.medium};--bad-on:${on.bad}}` +
    FIXED
  );
}
