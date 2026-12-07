const FONT_BASES = Object.freeze({
  bold: { upper: 0x1d400, lower: 0x1d41a, digits: 0x1d7ce },
  italic: { upper: 0x1d434, lower: 0x1d44e },
  boldItalic: { upper: 0x1d468, lower: 0x1d482 },
  sans: { upper: 0x1d5a0, lower: 0x1d5ba, digits: 0x1d7e2 },
  sansBold: { upper: 0x1d5d4, lower: 0x1d5ee, digits: 0x1d7ec },
  monospace: { upper: 0x1d670, lower: 0x1d68a, digits: 0x1d7f6 }
});

const FONT_KEYS = Object.freeze(['normal', ...Object.keys(FONT_BASES)]);

function styleNickname(name, font = 'normal') {
  const bases = FONT_BASES[font];
  if (!bases) return String(name);

  return Array.from(String(name), char => {
    const code = char.codePointAt(0);
    if (font === 'italic' && code === 0x68) return '\u210e';
    if (code >= 0x41 && code <= 0x5a && bases.upper) return String.fromCodePoint(bases.upper + code - 0x41);
    if (code >= 0x61 && code <= 0x7a && bases.lower) return String.fromCodePoint(bases.lower + code - 0x61);
    if (code >= 0x30 && code <= 0x39 && bases.digits) return String.fromCodePoint(bases.digits + code - 0x30);
    return char;
  }).join('');
}

module.exports = { FONT_KEYS, styleNickname };
