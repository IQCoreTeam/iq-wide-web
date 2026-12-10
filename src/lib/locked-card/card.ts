// Card image for a hanLock-encrypted inscription: the QUANTUM INSCRIBED
// template with the start of the ciphertext printed in a white box. The
// ciphertext is stamped from Unifont bitmaps (it covers all 11,172 Hangul
// syllables), so the same ciphertext always yields the same bytes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng, encodePng } from "../skill-card/png";
import { drawGlyph } from "../skill-card/text";
import { getFont } from "../skill-card/unifont";

// The white box, in template pixels. Its width holds whole 32px syllables.
const BOX = { x: 208, y: 664, width: 608, height: 304 };
const FRAME = [[20, 0xff], [16, 0x00], [12, 0xff], [8, 0x00], [0, 0xff]]; // [pixels outside the box, grey level]
const CORNER = 4;
const PAD = 16;
const SCALE = 2; // a Hangul glyph is 16x16 font pixels
const LINE_HEIGHT = 16 * SCALE + 6;
const ELLIPSIS = "...";

let template: ReturnType<typeof decodePng> | null = null;

export function renderLockedCard(ciphertext: string): Buffer {
  template ??= decodePng(readFileSync(join(process.cwd(), "public", "cards", "hanlock.png")));
  const { width, height } = template;
  const rgb = Buffer.from(template.rgb);
  // A dialog-box frame, painted from the outside in: a thin black line, a
  // white gap, a thick black line, then the white box. Each layer loses its
  // corner pixels, which rounds the frame the way pixel art does.
  for (const [grow, value] of FRAME) {
    const top = BOX.y - grow;
    const bottom = BOX.y + BOX.height + grow;
    for (let y = top; y < bottom; y++) {
      const notch = y < top + CORNER || y >= bottom - CORNER ? CORNER : 0;
      rgb.fill(value, (y * width + BOX.x - grow + notch) * 3, (y * width + BOX.x + BOX.width + grow - notch) * 3);
    }
  }

  const font = getFont();
  const widthOf = (ch: string) => (font.get(ch.codePointAt(0) as number)?.width ?? 8) * SCALE;
  const lineWidth = BOX.width - PAD * 2;
  const lineCount = Math.floor((BOX.height - PAD * 2 + 6) / LINE_HEIGHT);
  const chars = Array.from(ciphertext.replace(/\s+/g, ""));
  let at = 0;
  for (let line = 0; line < lineCount && at < chars.length; line++) {
    // the last line keeps room for the ellipsis when text is left over
    const last = line === lineCount - 1;
    let x = BOX.x + PAD;
    const y = BOX.y + PAD + line * LINE_HEIGHT;
    const stamp = (ch: string) => {
      const glyph = font.get(ch.codePointAt(0) as number);
      if (glyph) drawGlyph(rgb, width, glyph, x, y, SCALE, [0, 0, 0]);
      x += widthOf(ch);
    };
    while (at < chars.length) {
      const room = BOX.x + PAD + lineWidth - x;
      const rest = chars.length - at - 1;
      const reserve = last && rest > 0 ? ELLIPSIS.length * 8 * SCALE : 0;
      if (widthOf(chars[at]) + reserve > room) break;
      stamp(chars[at++]);
    }
    if (last && at < chars.length) for (const dot of ELLIPSIS) stamp(dot);
  }
  return encodePng(width, height, rgb);
}
