/** QR codes are made here, in the browser and in the tests, from the `uqr` encoder. Nothing is fetched from anywhere. */
import { encode } from 'uqr';

/** Error correction M (about 15 % damage survives) and the standard four-module quiet zone. */
export function qrMatrix(text: string): boolean[][] {
  return encode(text, { ecc: 'M', border: 4 }).data;
}

/** The SVG path for the dark modules: one rectangle per horizontal run, so the markup stays small. */
export function qrPath(matrix: boolean[][]): { d: string; size: number } {
  let d = '';
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      let run = 1;
      while (row[x + run]) run++;
      d += `M${x} ${y}h${run}v1h-${run}z`;
      x += run;
    }
  });
  return { d, size: matrix.length };
}
