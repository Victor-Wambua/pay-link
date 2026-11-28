// Computes WCAG contrast ratios for the colour pairs the interface uses, in both themes, from the tokens in
// web/src/styles.css. Text needs 4.5:1, interface parts and focus rings 3:1. Writes docs/evidence/contrast.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const css = readFileSync('web/src/styles.css', 'utf8');
function tokens(block) {
  const out = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] = m[2];
  return out;
}
const light = tokens(css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: dark)')));
const dark = tokens(css.slice(css.indexOf(":root[data-theme='dark'] {")));

const lum = (hex) => {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// [foreground token, background token, minimum, where it is used]
const pairs = [
  ['ink', 'paper', 4.5, 'body text on the page'],
  ['ink', 'card', 4.5, 'text on cards, fields and the tag'],
  ['ink', 'paper-2', 4.5, 'text on banners and the Try this box'],
  ['ink-2', 'paper', 4.5, 'secondary text on the page'],
  ['ink-2', 'card', 4.5, 'secondary text and hints on cards'],
  ['ink-2', 'paper-2', 4.5, 'secondary text on banners and table heads'],
  ['accent', 'paper', 4.5, 'links on the page'],
  ['accent', 'card', 4.5, 'links on cards'],
  ['accent-ink', 'accent', 4.5, 'primary button label'],
  ['ink', 'accent-soft', 4.5, 'selected choice'],
  ['ink-2', 'accent-soft', 4.5, 'hint inside a selected choice'],
  ['ok', 'paper', 4.5, 'Paid text on the page'],
  ['ok', 'card', 4.5, 'Paid text on cards'],
  ['ok', 'ok-soft', 4.5, 'Genuine paid link notice'],
  ['bad', 'paper', 4.5, 'error text on the page'],
  ['bad', 'card', 4.5, 'error text on cards'],
  ['bad', 'bad-soft', 4.5, 'failure notice and offline banner'],
  ['warn', 'warn-soft', 4.5, 'needs-attention notice and sandbox banner'],
  ['warn', 'paper', 4.5, 'review status text on the page'],
  ['warn', 'card', 4.5, 'review status text on cards'],
  ['paper', 'bad', 4.5, 'danger button label'],
  ['paper', 'ink', 4.5, 'update bar text'],
  ['focus', 'paper', 3, 'focus ring on the page'],
  ['focus', 'card', 3, 'focus ring on cards'],
  ['focus', 'paper-2', 3, 'focus ring on banners'],
  ['rule-strong', 'card', 3, 'field and button borders (interface part)'],
  ['rule-strong', 'paper', 3, 'borders on the page'],
  ['accent', 'card', 3, 'selected-choice border and progress bar'],
  ['ink', 'paper', 3, 'status shapes and outlined buttons'],
];

let fail = 0;
const lines = [
  '# Contrast, computed',
  '',
  'Ratios from the colour tokens in `web/src/styles.css` (WCAG 2 relative luminance). Run `npm run contrast`.',
  '',
];
for (const [name, set] of [
  ['Light', light],
  ['Dark', dark],
]) {
  lines.push(`## ${name}`, '', '| Pair | Used for | Ratio | Needs | Result |', '|---|---|---|---|---|');
  for (const [fg, bg, min, use] of pairs) {
    const r = ratio(set[fg], set[bg]);
    const ok = r >= min;
    if (!ok) fail++;
    lines.push(
      `| \`${fg}\` ${set[fg]} on \`${bg}\` ${set[bg]} | ${use} | ${r.toFixed(2)}:1 | ${min}:1 | ${ok ? 'pass' : 'FAIL'} |`,
    );
  }
  lines.push('');
}
mkdirSync('docs/evidence', { recursive: true });
writeFileSync('docs/evidence/contrast.md', `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
console.log(fail ? `${fail} pairs below the requirement` : 'All pairs pass.');
process.exit(fail ? 1 : 0);
