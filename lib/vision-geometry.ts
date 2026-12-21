import type { VisionLine } from './vision-layout';

/** Pure geometry of OCR boxes: page orientation, small tilt, glued registration tags and printed rows. */
const plain = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
const compact = (value: string) => plain(value).replace(/[^A-Z0-9<]/g, '');
export const usableLine = (line: VisionLine) => line.confidence >= 45 && Array.isArray(line.box) && line.box.length === 4 && line.box.every(p => p.length === 2 && p.every(Number.isFinite));
const bounds = (line: VisionLine) => {
  const xs = line.box.map(p => p[0]), ys = line.box.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};
const map = (lines: VisionLine[], move: (p: number[]) => number[]) => lines.map(line => ({ ...line, box: line.box.map(move) }));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** EU box codes printed on a registration certificate. */
const TAG = /^(?:[ABEGHIKJQ]|C[.,]?\s?[134](?:[.,]?[1A-C])?|D[.,]?\s?[123](?:[.,]1)?|F[.,]?\s?[123]|G[.,]?\s?1|J[.,]?\s?[123]|P[.,]?\s?[1236]|S[.,]?\s?[12]|U[.,]?\s?[12]|V[.,]?\s?[79]|X[.,]?\s?1|Y[.,]?\s?[1-6]|Z[.,]?\s?[1-4])$/;
export function registrationTag(text: string): string | null {
  const value = plain(text).trim().replace(/^[([|]+|[)\]|:;(]+$/g, '').replace(/[.]+$/, '').trim();
  if (!TAG.test(value)) return null;
  const parts = value.replace(/[.,\s]/g, '');
  return parts.length === 1 ? parts : parts.length === 2 ? parts[0] + '.' + parts[1] : parts[0] + '.' + parts[1] + (/\d/.test(parts[2]) ? '.' + parts[2] : parts[2].toLowerCase());
}
const numberedTag = (text: string) => { const tag = registrationTag(text); return tag && tag.length > 1 ? tag : null; };
export function looksLikeRegistration(lines: VisionLine[]) {
  const all = compact(lines.map(line => line.text).join(' '));
  if (/DEMANDEDECERTIFICAT|CERTIFICATDECESSION|DECLARATIONDECESSION|CARTENATIONALE|IDENTITYCARD/.test(all)) return false;
  return /CERTIFICATD?I?M+ATRICULATION|CARTEGRISE|CRFRA/.test(all) || new Set(lines.map(line => numberedTag(line.text)).filter(Boolean)).size >= 4;
}

/** 90-degree orientation of the whole page. Each line is already readable on its own; only positions are turned. */
export function uprightDegrees(lines: VisionLine[]): 0 | 90 | 180 | 270 {
  const long = lines.filter(line => line.text.trim().length >= 6).map(bounds);
  if (long.length < 3) return 0;
  const vertical = long.filter(box => box.h > box.w * 1.5).length > long.length * .6;
  const horizontal = long.filter(box => box.w > box.h * 1.5).length > long.length * .6;
  if (!vertical && !horizontal) return 0;
  const score = (degrees: 0 | 90 | 180 | 270) => {
    const turned = turn(lines, degrees).map(line => ({ text: line.text, c: compact(line.text), ...bounds(line) }));
    const top = Math.min(...turned.map(l => l.y)), height = Math.max(1, Math.max(...turned.map(l => l.y + l.h)) - top);
    const place = (l: { y: number; h: number }) => (l.y + l.h / 2 - top) / height;
    let points = 0;
    for (const line of turned) {
      if (/CERTIFICATD?I?M+ATRICULATION|CARTENATIONALE|PASSEPORT|REPUBLIQUEFRANCAISE|IDENTITYCARD/.test(line.c)) points += place(line) < .5 ? 3 : -3;
      if (line.c.length >= 26 && line.c.includes('<<')) points += place(line) > .5 ? 3 : -3;
      // A numbered box is printed to the left of its value, never to the right.
      if (numberedTag(line.text)) {
        const near = turned.filter(o => o !== line && !registrationTag(o.text) && Math.abs(o.y + o.h / 2 - line.y - line.h / 2) < Math.max(o.h, line.h) * .6);
        if (near.some(o => o.x >= line.x + line.w * .8 && o.x - line.x - line.w < line.h * 3)) points++;
        if (near.some(o => o.x + o.w <= line.x + line.w * .2 && line.x - o.x - o.w < line.h * 3)) points--;
      }
    }
    return points;
  };
  const options: (0 | 90 | 180 | 270)[] = vertical ? [90, 270] : [0, 180];
  const [a, b] = options.map(score);
  if (vertical) return a === b ? 0 : a > b ? 90 : 270;
  return b >= a + 3 ? 180 : 0;
}
export function turn(lines: VisionLine[], degrees: 0 | 90 | 180 | 270): VisionLine[] {
  if (degrees === 0) return lines;
  const all = lines.flatMap(line => line.box), right = Math.max(...all.map(p => p[0])), bottom = Math.max(...all.map(p => p[1]));
  // Corners start again from the upper left one, as the engine returns them on an upright page.
  return map(lines, ([x, y]) => degrees === 180 ? [right - x, bottom - y] : degrees === 90 ? [bottom - y, x] : [y, right - x]).map(line => {
    const first = line.box.reduce((best, p, index) => p[0] + p[1] < line.box[best][0] + line.box[best][1] ? index : best, 0);
    return { ...line, box: [...line.box.slice(first), ...line.box.slice(0, first)] };
  });
}
/** Small tilt, measured on the baselines of the longest lines. */
export function straighten(lines: VisionLine[]): VisionLine[] {
  const slopes = lines.flatMap(line => {
    const points = [...line.box].sort((a, b) => a[1] - b[1]), box = bounds(line);
    if (box.w < box.h * 2 || line.text.trim().length < 6) return [];
    // Corner order may vary: use the two upper corners seen from the left.
    const byX = [...points].sort((a, b) => a[0] - b[0]);
    const left = byX.slice(0, 2).sort((a, b) => a[1] - b[1])[0], right = byX.slice(2).sort((a, b) => a[1] - b[1])[0];
    return right[0] - left[0] > 1 ? [Math.atan2(right[1] - left[1], right[0] - left[0])] : [];
  });
  if (slopes.length < 3) return lines;
  const angle = median(slopes);
  if (Math.abs(angle) < .008 || Math.abs(angle) > .35) return lines;
  const cos = Math.cos(-angle), sin = Math.sin(-angle);
  return map(lines, ([x, y]) => [x * cos - y * sin, x * sin + y * cos]);
}
/** "B14/09/2019", "P.3ES", "V.7116": a tag and its value read as one box. Characters are kept, only separated. */
export function splitTags(lines: VisionLine[]): VisionLine[] {
  return lines.flatMap(line => {
    const text = line.text.trim(), upper = plain(text);
    if (registrationTag(text)) return [line];
    const match = /^B\s*[.:)]?\s*(?=\d{2}[ /.-]\d{2}[ /.-]\d{4}$)/.exec(upper) ?? /^I\s*[.:)]?\s*(?=\d{2}[ /.-]\d{2}[ /.-]\d{4}$)/.exec(upper)
      ?? /^A\s*[.:)]?\s*(?=[A-Z]{2}-\d{3}-[A-Z]{2}$)/.exec(upper) ?? /^E\s*[.:)]?\s*(?=[A-HJ-NPR-Z0-9]{17}$)/.exec(upper)
      ?? /^(?:C[.,]\s?[13]|D[.,]\s?[123]|F[.,]\s?[123]|J[.,]\s?[123]|P[.,]\s?[1236]|S[.,]\s?[12]|U[.,]\s?[12]|V[.,]\s?[79])\s*[:)|]?\s*(?=[A-Z0-9])/.exec(upper) ?? /^(?:C[13]|D[123]|F[123]|P[1236]|V[79])\s+(?=[A-Z0-9])/.exec(upper);
    if (!match || match[0].length >= text.length || upper.length !== text.length) return [line];
    const share = match[0].length / text.length, [tl, tr, br, bl] = line.box;
    const between = (a: number[], b: number[]) => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];
    const middleTop = between(tl, tr), middleBottom = between(bl, br);
    return [{ ...line, text: match[0].trim(), box: [tl, middleTop, middleBottom, bl] }, { ...line, text: text.slice(match[0].length), box: [middleTop, tr, br, middleBottom] }];
  });
}
export type Placed<T extends VisionLine = VisionLine> = T & { x: number; y: number; w: number; h: number };
export const place = (line: VisionLine): Placed => ({ ...line, ...bounds(line) });
/** Printed rows, top to bottom. Small labels and large values of one row share a baseline, not a top edge. */
export function printedRows<T extends Placed>(lines: T[]): T[][] {
  const rows: T[][] = [];
  for (const line of [...lines].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2))) {
    const middle = line.y + line.h / 2;
    const row = rows.find(items => items.every(other => {
      const overlap = Math.min(other.y + other.h, line.y + line.h) - Math.max(other.y, line.y);
      return overlap > Math.min(other.h, line.h) * .4 && Math.abs(other.y + other.h / 2 - middle) < Math.max(other.h, line.h) * .5;
    }));
    if (row) row.push(line); else rows.push([line]);
  }
  for (const row of rows) row.sort((a, b) => a.x - b.x);
  return rows.sort((a, b) => median(a.map(l => l.y + l.h / 2)) - median(b.map(l => l.y + l.h / 2)));
}
/** Values printed to the right of a registration tag, plus the rows that continue C.1 and C.3 in the same column. */
export function registrationPairs(lines: Placed[]): { text: string; used: Placed[] }[] {
  const rows = printedRows(lines), pairs: { text: string; used: Placed[]; tag: Placed; value: Placed }[] = [];
  const tagOf = (line: Placed) => registrationTag(line.text);
  for (const [index, row] of rows.entries()) {
    for (let i = 0; i < row.length; i++) {
      const tag = tagOf(row[i]);
      if (!tag) continue;
      const values: Placed[] = [];
      for (let j = i + 1; j < row.length && !tagOf(row[j]); j++) {
        const previous = values.at(-1) ?? row[i];
        // A first value may stand further from its small label than the words of one value from each other.
        if (row[j].x - previous.x - previous.w > row[j].h * (values.length ? 1.2 : 4)) break;
        values.push(row[j]);
      }
      if (!values.length) continue;
      const parts = [values.map(value => value.text.trim()).join(' ')], used = [row[i], ...values];
      if (tag === 'C.1' || tag === 'C.3') {
        const town = (text: string) => /\b\d{5}\s+\p{L}{2}/u.test(text);
        let last = values[0];
        for (let next = index + 1; next < rows.length && parts.length < (tag === 'C.1' ? 2 : 4) && !(tag === 'C.3' && town(parts.join(' '))); next++) {
          const left = rows[next].filter(line => line.x < last.x - last.h * .8 && line.x > row[i].x - last.h * 2);
          // A value glued to its tag ("C.1EXEMPLE") continues under the tag itself.
          const found = rows[next].find(line => Math.abs(line.x - last.x) < last.h * 1.2) ?? (rows[next].some(tagOf) ? undefined : rows[next].find(line => Math.abs(line.x - row[i].x) < last.h * 1.2));
          if (left.some(tagOf) || !found || tagOf(found) || found.y - last.y > last.h * 2.6 || found.h < last.h * .6) break;
          if (tag === 'C.1' && (!/^[\p{L}][\p{L}\s'’&.-]*$/u.test(found.text.trim()) || /^(?:EST LE|CERTIFICAT|COUPON|DATE|ADRESSE|TAMPON)/.test(plain(found.text)) || /PROPRIETAIRE/.test(plain(found.text)))) break;
          parts.push(found.text.trim()); used.push(found); last = found;
        }
      }
      pairs.push({ text: tag + ' : ' + parts.join(tag === 'C.1' ? '\n' : ' '), used, tag: row[i], value: values[0] });
    }
  }
  return pairs;
}
/** Short texts may be read upside down (999 as 666, GO as 05): they are not trusted on a turned photo. */
export const ambiguousWhenTurned = (text: string) => !registrationTag(text) && (text.trim().length <= 3 || /^[01689]{1,4}$/.test(text.trim()));
