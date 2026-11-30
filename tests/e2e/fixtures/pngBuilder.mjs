import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MINIMAL_GIF_BYTES = Buffer.from(
  '47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b',
  'hex',
);

const GLYPHS_5X7 = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00110', '01100'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  "'": ['00100', '00100', '01000', '00000', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function normalizeColor(color, fallback = [255, 255, 255, 255]) {
  if (!color) return [...fallback];
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        255,
      ];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255,
      ];
    }
    throw new TypeError(`Invalid hex color: ${color}`);
  }
  if (Array.isArray(color) || ArrayBuffer.isView(color)) {
    if (color.length < 3) {
      throw new TypeError('Color array must have at least 3 channels');
    }
    return [
      clampByte(color[0]),
      clampByte(color[1]),
      clampByte(color[2]),
      color.length >= 4 ? clampByte(color[3]) : 255,
    ];
  }
  throw new TypeError('Unsupported color format');
}

function resolveBoxPixels(box, width, height) {
  if (!box) return null;
  if (Array.isArray(box) && box.length === 4) {
    const [ymin, xmin, ymax, xmax] = box;
    const x0 = Math.max(0, Math.min(width, Math.round((xmin / 1000) * width)));
    const y0 = Math.max(0, Math.min(height, Math.round((ymin / 1000) * height)));
    const x1 = Math.max(x0, Math.min(width, Math.round((xmax / 1000) * width)));
    const y1 = Math.max(y0, Math.min(height, Math.round((ymax / 1000) * height)));
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  if (typeof box === 'object' && Number.isFinite(box.x) && Number.isFinite(box.y)) {
    const x0 = Math.max(0, Math.min(width, Math.round(box.x)));
    const y0 = Math.max(0, Math.min(height, Math.round(box.y)));
    const x1 = Math.max(x0, Math.min(width, Math.round(box.x + box.width)));
    const y1 = Math.max(y0, Math.min(height, Math.round(box.y + box.height)));
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  throw new TypeError('Invalid box specification');
}

function createMulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fillRect(rgba, imgW, imgH, x, y, w, h, color) {
  const [r, g, b, a] = normalizeColor(color);
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(imgW, Math.round(x + w));
  const y1 = Math.min(imgH, Math.round(y + h));
  for (let py = y0; py < y1; py++) {
    let idx = (py * imgW + x0) * 4;
    for (let px = x0; px < x1; px++) {
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
      idx += 4;
    }
  }
}

function drawRectBorder(rgba, imgW, imgH, x, y, w, h, borderWidth, color) {
  const bw = Math.max(1, Math.round(borderWidth));
  fillRect(rgba, imgW, imgH, x, y, w, bw, color);
  fillRect(rgba, imgW, imgH, x, y + h - bw, w, bw, color);
  fillRect(rgba, imgW, imgH, x, y, bw, h, color);
  fillRect(rgba, imgW, imgH, x + w - bw, y, bw, h, color);
}

function drawDiagonalLine(rgba, imgW, imgH, x0, y0, x1, y1, thickness, color) {
  const [r, g, b, a] = normalizeColor(color);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(Math.abs(dx), Math.abs(dy), 1);
  const half = Math.floor(thickness / 2);
  for (let i = 0; i <= steps; i++) {
    const cx = Math.round(x0 + (dx * i) / steps);
    const cy = Math.round(y0 + (dy * i) / steps);
    for (let oy = -half; oy <= half; oy++) {
      const py = cy + oy;
      if (py < 0 || py >= imgH) continue;
      for (let ox = -half; ox <= half; ox++) {
        const px = cx + ox;
        if (px < 0 || px >= imgW) continue;
        const idx = (py * imgW + px) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = a;
      }
    }
  }
}

function measureGlyphLineWidth(line, scale, letterSpacing) {
  if (!line.length) return 0;
  const charW = 5 * scale;
  const gap = letterSpacing * scale;
  return line.length * charW + (line.length - 1) * gap;
}

function wrapTextLines(text, maxWidth, scale, letterSpacing) {
  const rawLines = String(text ?? '')
    .toUpperCase()
    .split(/\r?\n/);
  if (!maxWidth || maxWidth <= 0) return rawLines;

  const lines = [];
  for (const rawLine of rawLines) {
    const words = rawLine.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (measureGlyphLineWidth(candidate, scale, letterSpacing) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function drawText(rgba, imgW, imgH, text, options = {}) {
  const color = normalizeColor(options.color ?? [20, 20, 25, 255]);
  let scale = Math.max(1, Math.round(options.scale ?? 3));
  const letterSpacing = options.letterSpacing ?? 1;
  const lineSpacing = options.lineSpacing ?? 2;
  const box = options.box ? resolveBoxPixels(options.box, imgW, imgH) : null;
  const margin = options.margin ?? 12;

  let maxWidth = options.maxWidth ?? (box ? Math.max(20, box.width - margin * 2) : null);
  let lines = wrapTextLines(text, maxWidth, scale, letterSpacing);

  // Shrink scale if box height/width would be exceeded so text never touches box border
  if (box) {
    while (scale > 1) {
      const charH = 7 * scale;
      const lineGap = lineSpacing * scale;
      const totalH = lines.length * charH + Math.max(0, lines.length - 1) * lineGap;
      const widest = lines.reduce(
        (m, line) => Math.max(m, measureGlyphLineWidth(line, scale, letterSpacing)),
        0,
      );
      if (totalH <= box.height - margin * 2 && widest <= box.width - margin * 2) {
        break;
      }
      scale -= 1;
      maxWidth = Math.max(20, box.width - margin * 2);
      lines = wrapTextLines(text, maxWidth, scale, letterSpacing);
    }
  }

  const charW = 5 * scale;
  const charH = 7 * scale;
  const charGap = letterSpacing * scale;
  const lineGap = lineSpacing * scale;
  const totalHeight = lines.length * charH + Math.max(0, lines.length - 1) * lineGap;

  let startY = options.y;
  if (startY === undefined) {
    startY = box ? box.y + Math.floor((box.height - totalHeight) / 2) : 0;
  }

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineW = measureGlyphLineWidth(line, scale, letterSpacing);
    let cursorX = options.x;
    if (cursorX === undefined) {
      cursorX = box ? box.x + Math.floor((box.width - lineW) / 2) : 0;
    }
    const lineY = startY + li * (charH + lineGap);

    for (let ci = 0; ci < line.length; ci++) {
      const ch = line[ci];
      const glyph = GLYPHS_5X7[ch] ?? GLYPHS_5X7[' '];
      for (let gy = 0; gy < 7; gy++) {
        const row = glyph[gy];
        for (let gx = 0; gx < 5; gx++) {
          if (row[gx] === '1') {
            fillRect(
              rgba,
              imgW,
              imgH,
              cursorX + gx * scale,
              lineY + gy * scale,
              scale,
              scale,
              color,
            );
          }
        }
      }
      cursorX += charW + charGap;
    }
  }
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crc = zlib.crc32(dataBuf, zlib.crc32(typeBuf)) >>> 0;
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc, 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

export function encodeRgbaPng(width, height, rgbaBuffer, options = {}) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const rowBytes = width * 4;
  const expectedLength = rowBytes * height;
  if (!rgbaBuffer || typeof rgbaBuffer.length !== 'number' || rgbaBuffer.length < expectedLength) {
    throw new RangeError(`rgbaBuffer too small: expected ${expectedLength} bytes`);
  }

  const src = Buffer.isBuffer(rgbaBuffer)
    ? rgbaBuffer
    : Buffer.from(rgbaBuffer.buffer, rgbaBuffer.byteOffset, rgbaBuffer.byteLength);

  const raw = Buffer.allocUnsafe((1 + rowBytes) * height);
  for (let y = 0; y < height; y++) {
    const destOffset = y * (1 + rowBytes);
    raw[destOffset] = 0; // Filter type 0 (None)
    src.copy(raw, destOffset + 1, y * rowBytes, (y + 1) * rowBytes);
  }

  const compressionLevel =
    options.compressionLevel ?? (width * height > 2_000_000 ? 1 : 6);
  const compressed = zlib.deflateSync(raw, { level: compressionLevel });

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression method
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace method

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function createSolidPng({
  width = 128,
  height = 128,
  color = [255, 255, 255, 255],
} = {}) {
  const rgba = Buffer.alloc(width * height * 4);
  fillRect(rgba, width, height, 0, 0, width, height, color);
  return encodeRgbaPng(width, height, rgba);
}

function drawBubbleAndText(rgba, imgW, imgH, opts) {
  const bubbleBoxPx = resolveBoxPixels(opts.bubbleBox, imgW, imgH);
  const bubbleColor = normalizeColor(opts.bubbleColor ?? [255, 255, 255, 255]);
  const borderColor = normalizeColor(opts.borderColor ?? [25, 25, 30, 255]);
  const borderWidth = opts.borderWidth ?? 4;
  const bubblePadding = opts.bubblePadding ?? 20;

  if (bubbleBoxPx) {
    // Expand bubble outward so bubbleBoxPx perimeter sits on 100% uniform bubbleColor
    const outerX = Math.max(0, bubbleBoxPx.x - bubblePadding);
    const outerY = Math.max(0, bubbleBoxPx.y - bubblePadding);
    const outerR = Math.min(imgW, bubbleBoxPx.x + bubbleBoxPx.width + bubblePadding);
    const outerB = Math.min(imgH, bubbleBoxPx.y + bubbleBoxPx.height + bubblePadding);
    const outerW = outerR - outerX;
    const outerH = outerB - outerY;

    fillRect(rgba, imgW, imgH, outerX, outerY, outerW, outerH, bubbleColor);
    if (borderWidth > 0) {
      drawRectBorder(rgba, imgW, imgH, outerX, outerY, outerW, outerH, borderWidth, borderColor);
    }
  }

  const textBlocks = opts.textBlocks ?? (opts.text ? [{ text: opts.text }] : []);
  for (const block of textBlocks) {
    const targetBox = block.box
      ? resolveBoxPixels(block.box, imgW, imgH)
      : bubbleBoxPx ?? { x: 40, y: 40, width: imgW - 80, height: imgH - 80 };
    drawText(rgba, imgW, imgH, block.text ?? '', {
      box: targetBox,
      scale: block.scale ?? opts.textScale ?? 3,
      color: block.color ?? opts.textColor ?? [20, 20, 25, 255],
      margin: block.margin ?? 14,
    });
  }
}

export function createSolidBubblePng(options = {}) {
  const width = options.width ?? 800;
  const height = options.height ?? 1200;
  const bgColor = normalizeColor(options.bgColor ?? [235, 238, 245, 255]);
  const rgba = Buffer.alloc(width * height * 4);

  fillRect(rgba, width, height, 0, 0, width, height, bgColor);

  // Subtle comic panel frame and speed-line accents outside speech bubbles
  drawRectBorder(rgba, width, height, 12, 12, width - 24, height - 24, 3, [180, 186, 200, 255]);
  for (let i = 0; i < 6; i++) {
    const yStart = Math.round(height * (0.45 + i * 0.08));
    drawDiagonalLine(
      rgba,
      width,
      height,
      24,
      yStart,
      Math.round(width * 0.25),
      Math.max(24, yStart - 60),
      2,
      [210, 214, 224, 255],
    );
  }

  if (Array.isArray(options.bubbles)) {
    for (const b of options.bubbles) {
      drawBubbleAndText(rgba, width, height, b);
    }
  } else {
    const bubbleBox = options.bubbleBox === undefined ? [100, 120, 320, 880] : options.bubbleBox;
    const textBlocks =
      options.textBlocks ?? [{ text: options.text ?? 'SENIOR BROTHER!' }];
    drawBubbleAndText(rgba, width, height, {
      bubbleBox,
      bubbleColor: options.bubbleColor,
      borderColor: options.borderColor,
      borderWidth: options.borderWidth,
      bubblePadding: options.bubblePadding,
      textBlocks,
      textScale: options.textScale,
      textColor: options.textColor,
    });
  }

  return encodeRgbaPng(width, height, rgba, options);
}

function paintGradientMistBackground(rgba, imgW, imgH, startY, endY, opts) {
  const topColor = normalizeColor(opts.topColor ?? [28, 42, 78, 255]);
  const bottomColor = normalizeColor(opts.bottomColor ?? [168, 112, 148, 255]);
  const accentColor = normalizeColor(opts.accentColor ?? [220, 195, 240, 255]);
  const mistAmplitude = opts.mistAmplitude ?? 18;
  const rand = createMulberry32(opts.seed ?? 42);
  const bandHeight = Math.max(1, endY - startY);
  const phaseX = rand() * Math.PI * 2;
  const phaseY = rand() * Math.PI * 2;

  for (let y = startY; y < endY; y++) {
    const ty = (y - startY) / bandHeight;
    const sinY = Math.sin(ty * Math.PI * 3 + phaseY);
    for (let x = 0; x < imgW; x++) {
      const tx = x / Math.max(1, imgW - 1);
      const t = Math.min(1, Math.max(0, ty * 0.8 + tx * 0.2));
      const mist =
        mistAmplitude *
        (0.6 * Math.sin(tx * Math.PI * 4 + phaseX) * sinY +
          0.4 * Math.cos((tx + ty) * Math.PI * 5));
      const halo = Math.exp(-(((tx - 0.5) * 2.2) ** 2 + ((ty - 0.45) * 2.4) ** 2)) * 0.18;

      const idx = (y * imgW + x) * 4;
      for (let c = 0; c < 3; c++) {
        const base = topColor[c] * (1 - t) + bottomColor[c] * t;
        const withHalo = base * (1 - halo) + accentColor[c] * halo;
        rgba[idx + c] = clampByte(withHalo + mist);
      }
      rgba[idx + 3] = 255;
    }
  }
}

export function createGradientArtPng(options = {}) {
  const width = options.width ?? 800;
  const height = options.height ?? 1200;
  const textBox = options.textBox ?? [250, 150, 450, 850];
  const text = options.text ?? 'THE DRAGON GATE';
  const textColor = normalizeColor(options.textColor ?? [255, 255, 255, 255]);

  const rgba = Buffer.alloc(width * height * 4);
  paintGradientMistBackground(rgba, width, height, 0, height, options);

  if (textBox && text) {
    const boxPx = resolveBoxPixels(textBox, width, height);
    drawText(rgba, width, height, text, {
      box: boxPx,
      scale: options.textScale ?? 3,
      color: textColor,
      margin: 14,
    });
  }

  return encodeRgbaPng(width, height, rgba, options);
}

export function createTallWebtoonPng(options = {}) {
  const width = options.width ?? 800;
  const height = options.height ?? 3600;
  const gutterHeight = options.gutterHeight ?? 36;
  const bands = options.bands ?? [
    {
      type: 'solid',
      topColor: [236, 240, 248, 255],
      bubbleBox: [180, 120, 680, 880],
      text: 'WELCOME TO THE TOWER',
    },
    {
      type: 'gradient',
      topColor: [25, 45, 85, 255],
      bottomColor: [145, 95, 145, 255],
      textBox: [250, 140, 720, 860],
      text: 'WATCH YOUR STEP',
    },
    {
      type: 'solid',
      topColor: [242, 238, 232, 255],
      bubbleBox: [200, 140, 700, 860],
      text: 'THE FINAL TRIAL',
    },
  ];

  const rgba = Buffer.alloc(width * height * 4);
  fillRect(rgba, width, height, 0, 0, width, height, [255, 255, 255, 255]);

  const totalSpecified = bands.reduce((acc, b) => acc + (b.height ?? 0), 0);
  const unspecifiedCount = bands.filter((b) => !b.height).length;
  const available = Math.max(100, height - gutterHeight * Math.max(0, bands.length - 1));
  const defaultBandH = unspecifiedCount > 0
    ? Math.floor((available - totalSpecified) / unspecifiedCount)
    : 0;

  let cursorY = 0;
  for (let i = 0; i < bands.length; i++) {
    const band = bands[i];
    const bandH = i === bands.length - 1
      ? Math.max(1, height - cursorY)
      : Math.max(40, band.height ?? defaultBandH);
    const endY = Math.min(height, cursorY + bandH);

    if (band.type === 'gradient' || band.bottomColor) {
      paintGradientMistBackground(rgba, width, height, cursorY, endY, {
        topColor: band.topColor ?? [30, 50, 90, 255],
        bottomColor: band.bottomColor ?? [160, 110, 140, 255],
        accentColor: band.accentColor ?? [225, 205, 240, 255],
        seed: 100 + i,
      });
      if (band.text) {
        const localBox = band.textBox ?? [250, 140, 720, 860];
        const pxBox = {
          x: Math.round((localBox[1] / 1000) * width),
          y: cursorY + Math.round((localBox[0] / 1000) * (endY - cursorY)),
          width: Math.round(((localBox[3] - localBox[1]) / 1000) * width),
          height: Math.round(((localBox[2] - localBox[0]) / 1000) * (endY - cursorY)),
        };
        drawText(rgba, width, height, band.text, {
          box: pxBox,
          scale: band.textScale ?? 3,
          color: band.textColor ?? [255, 255, 255, 255],
          margin: 14,
        });
      }
    } else {
      fillRect(
        rgba,
        width,
        height,
        0,
        cursorY,
        width,
        endY - cursorY,
        band.topColor ?? [236, 240, 248, 255],
      );
      const localBubble = band.bubbleBox ?? [200, 120, 700, 880];
      const pxBubble = {
        x: Math.round((localBubble[1] / 1000) * width),
        y: cursorY + Math.round((localBubble[0] / 1000) * (endY - cursorY)),
        width: Math.round(((localBubble[3] - localBubble[1]) / 1000) * width),
        height: Math.round(((localBubble[2] - localBubble[0]) / 1000) * (endY - cursorY)),
      };
      drawBubbleAndText(rgba, width, height, {
        bubbleBox: pxBubble,
        bubbleColor: band.bubbleColor ?? [255, 255, 255, 255],
        borderColor: band.borderColor ?? [25, 25, 30, 255],
        borderWidth: 4,
        bubblePadding: 20,
        textBlocks: band.text ? [{ text: band.text, scale: band.textScale ?? 3 }] : [],
      });
    }

    cursorY = endY + gutterHeight;
    if (cursorY >= height) break;
  }

  return encodeRgbaPng(width, height, rgba, options);
}

export function createLoneAPng(options = {}) {
  const width = options.width ?? 800;
  const height = options.height ?? 1000;
  const bgColor = normalizeColor(options.bgColor ?? [242, 242, 246, 255]);
  const letterBox = options.letterBox ?? [100, 80, 180, 160];
  const includeDialogue = options.includeDialogue ?? false;
  const dialogueText = options.dialogueText ?? 'WHO GOES THERE?';

  const rgba = Buffer.alloc(width * height * 4);
  fillRect(rgba, width, height, 0, 0, width, height, bgColor);

  const boxPx = resolveBoxPixels(letterBox, width, height);
  drawText(rgba, width, height, 'A', {
    box: boxPx,
    scale: options.letterScale ?? 4,
    color: [30, 30, 35, 255],
    margin: 6,
  });

  if (includeDialogue) {
    drawBubbleAndText(rgba, width, height, {
      bubbleBox: options.dialogueBox ?? [360, 140, 580, 860],
      textBlocks: [{ text: dialogueText, scale: 3 }],
    });
  }

  return encodeRgbaPng(width, height, rgba, options);
}

export function createSfxPng(options = {}) {
  const width = options.width ?? 800;
  const height = options.height ?? 1000;
  const sfxTexts = options.sfxTexts ?? ['STEP', 'BOOM', 'SWISH'];
  const includeDialogue = options.includeDialogue ?? true;
  const dialogueText = options.dialogueText ?? 'WATCH OUT!';

  const rgba = Buffer.alloc(width * height * 4);
  fillRect(rgba, width, height, 0, 0, width, height, [238, 236, 244, 255]);

  // Action speed lines
  for (let i = 0; i < 12; i++) {
    const y = Math.round((height / 13) * (i + 1));
    drawDiagonalLine(rgba, width, height, 20, y, width - 20, y - 35, 2, [205, 205, 220, 255]);
  }

  const sfxColors = [
    [180, 30, 40, 255],
    [200, 85, 15, 255],
    [35, 70, 165, 255],
  ];
  for (let i = 0; i < sfxTexts.length; i++) {
    const topNorm = 80 + i * 180;
    const sfxBox = resolveBoxPixels([topNorm, 80, topNorm + 130, 920], width, height);
    drawText(rgba, width, height, sfxTexts[i], {
      box: sfxBox,
      scale: options.sfxScale ?? 5,
      color: sfxColors[i % sfxColors.length],
      margin: 8,
    });
  }

  if (includeDialogue) {
    drawBubbleAndText(rgba, width, height, {
      bubbleBox: options.dialogueBox ?? [680, 160, 880, 840],
      textBlocks: [{ text: dialogueText, scale: 3 }],
    });
  }

  return encodeRgbaPng(width, height, rgba, options);
}

export function createMinimalGifBuffer() {
  return Buffer.from(MINIMAL_GIF_BYTES);
}

export function createInvalidImageBuffer() {
  return Buffer.from('CORRUPTED_NOT_AN_IMAGE_DATA_0000\x00\xff\xfe', 'latin1');
}

function toUint8View(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError('Expected Buffer or Uint8Array');
}

export function parsePngDimensions(buffer) {
  const bytes = toUint8View(buffer);
  if (bytes.length < 24) {
    throw new Error('Invalid PNG: buffer shorter than 24 bytes');
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('Invalid PNG: signature mismatch');
    }
  }
  const ihdrTag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (ihdrTag !== 'IHDR') {
    throw new Error(`Invalid PNG: expected IHDR chunk, got ${ihdrTag}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  return { width, height };
}

function isSofMarker(marker) {
  if (marker < 0xc0 || marker > 0xcf) return false;
  // Exclude DHT (0xC4), JPG (0xC8), DAC (0xCC)
  return marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

export function parseJpegDimensions(buffer) {
  const bytes = toUint8View(buffer);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('Invalid JPEG: missing SOI marker');
  }

  let offset = 2;
  while (offset < bytes.length) {
    // Skip any non-FF alignment bytes when scanning after SOS, or skip fill 0xFF
    while (offset < bytes.length && bytes[offset] !== 0xff) {
      offset++;
    }
    if (offset >= bytes.length) break;

    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.length) break;

    const marker = bytes[offset++];
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }
    if (marker === 0xd9) {
      break; // EOI
    }

    if (offset + 2 > bytes.length) {
      throw new Error('Truncated JPEG marker length');
    }
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new Error(`Invalid JPEG segment length ${segLen} at marker 0x${marker.toString(16)}`);
    }

    if (isSofMarker(marker)) {
      if (segLen < 7 || offset + 7 > bytes.length) {
        throw new Error('Truncated JPEG SOF segment');
      }
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      if (width === 0 || height === 0) {
        throw new Error(`Invalid JPEG dimensions: ${width}x${height}`);
      }
      return { width, height };
    }

    offset += segLen;

    // If SOS (0xDA) was reached before SOF, scan entropy-coded data for next marker
    if (marker === 0xda) {
      while (offset + 1 < bytes.length) {
        if (bytes[offset] === 0xff) {
          const next = bytes[offset + 1];
          if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff) {
            break;
          }
          offset += next === 0xff ? 1 : 2;
        } else {
          offset++;
        }
      }
    }
  }

  throw new Error('Invalid JPEG: SOF marker not found');
}
