export const HOST_THEMES = ['relay-dark', 'relay-light', 'high-contrast'];

export const STAGE_COLORS = {
  'relay-dark': '#070a10',
  'relay-light': '#0b1118',
  'high-contrast': '#000000',
};

export const PUBLISHED_TOKENS = {
  'text-accent': { 'relay-dark': '#5eead4', 'relay-light': '#115e59', 'high-contrast': '#5eead4' },
  'accent-color': { 'relay-dark': '#14b8a6', 'relay-light': '#0f766e', 'high-contrast': '#5eead4' },
  'text-primary': { 'relay-dark': '#f2f4f7', 'relay-light': '#0f1216', 'high-contrast': '#ffffff' },
  'text-secondary': { 'relay-dark': '#d9dee5', 'relay-light': '#1d232b', 'high-contrast': '#f2f4f7' },
  'text-tertiary': { 'relay-dark': '#8892a0', 'relay-light': '#3e4856', 'high-contrast': '#d9dee5' },
  'text-on-fill': { 'relay-dark': '#0f1216', 'relay-light': '#ffffff', 'high-contrast': '#000000' },
  'status-warning': { 'relay-dark': '#fbbf24', 'relay-light': '#92400e', 'high-contrast': '#fcd34d' },
  'status-danger': { 'relay-dark': '#f87171', 'relay-light': '#b91c1c', 'high-contrast': '#fca5a5' },
  'status-success': { 'relay-dark': '#4ade80', 'relay-light': '#166534', 'high-contrast': '#86efac' },
  'status-info': { 'relay-dark': '#22d3ee', 'relay-light': '#0e7490', 'high-contrast': '#67e8f9' },
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const ALLOWED_ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'title', 'desc']);
const SHAPE_ELEMENTS = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline']);
const COMMON_STYLE_ATTRS = new Set(['transform', 'fill', 'fill-rule', 'opacity']);
const GEOMETRY_ATTRS = {
  svg: new Set(['xmlns', 'viewBox', 'width', 'height', 'role', 'aria-label']),
  g: new Set([]),
  path: new Set(['d']),
  rect: new Set(['x', 'y', 'width', 'height', 'rx', 'ry']),
  circle: new Set(['cx', 'cy', 'r']),
  ellipse: new Set(['cx', 'cy', 'rx', 'ry']),
  polygon: new Set(['points']),
  polyline: new Set(['points']),
  title: new Set([]),
  desc: new Set([]),
};

export function parseHex(hex) {
  if (!HEX_RE.test(hex)) return null;
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

export function relativeLuminance(rgb) {
  const lin = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrastRatio(hexA, hexB) {
  const a = parseHex(hexA);
  const b = parseHex(hexB);
  if (!a || !b) return 0;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

export function resolveColorSpec(colorSpec, theme) {
  if (typeof colorSpec !== 'string') return null;
  if (HEX_RE.test(colorSpec)) return colorSpec.toLowerCase();
  if (colorSpec.startsWith('token:')) {
    const tokenName = colorSpec.slice('token:'.length);
    const map = PUBLISHED_TOKENS[tokenName];
    return map ? map[theme] ?? null : null;
  }
  return null;
}

function decodeXmlEntities(str) {
  return str.replace(/&([^;]+);/g, (full, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = parseInt(ent.slice(2), 16);
      if (!Number.isFinite(code) || code <= 0) throw new Error(`SVG_FORBIDDEN_ENTITY: ${full}`);
      return String.fromCodePoint(code);
    }
    if (ent.startsWith('#')) {
      const code = parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0) throw new Error(`SVG_FORBIDDEN_ENTITY: ${full}`);
      return String.fromCodePoint(code);
    }
    throw new Error(`SVG_FORBIDDEN_ENTITY: ${full}`);
  });
}

function numAttr(attrs, name, fallback = 0) {
  if (!(name in attrs)) return fallback;
  const v = Number(attrs[name]);
  if (!Number.isFinite(v)) throw new Error(`SVG_INVALID_NUMBER: ${name}=${attrs[name]}`);
  return v;
}

function shapeToPathData(tag, attrs) {
  if (tag === 'path') {
    const d = attrs.d;
    if (typeof d !== 'string' || !d.trim()) throw new Error('SVG_EMPTY_PATH');
    return d;
  }
  if (tag === 'rect') {
    const x = numAttr(attrs, 'x', 0);
    const y = numAttr(attrs, 'y', 0);
    const w = numAttr(attrs, 'width', 0);
    const h = numAttr(attrs, 'height', 0);
    if (w < 0 || h < 0) throw new Error('SVG_INVALID_RECT');
    return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  }
  if (tag === 'circle') {
    const cx = numAttr(attrs, 'cx', 0);
    const cy = numAttr(attrs, 'cy', 0);
    const r = numAttr(attrs, 'r', 0);
    if (r <= 0) throw new Error('SVG_INVALID_CIRCLE');
    return `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;
  }
  if (tag === 'ellipse') {
    const cx = numAttr(attrs, 'cx', 0);
    const cy = numAttr(attrs, 'cy', 0);
    const rx = numAttr(attrs, 'rx', 0);
    const ry = numAttr(attrs, 'ry', 0);
    if (rx <= 0 || ry <= 0) throw new Error('SVG_INVALID_ELLIPSE');
    return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
  }
  if (tag === 'polygon' || tag === 'polyline') {
    const raw = (attrs.points || '').trim();
    const nums = raw.split(/[\s,]+/).filter(Boolean).map(Number);
    if (nums.length < 4 || nums.length % 2 !== 0 || nums.some((n) => !Number.isFinite(n))) {
      throw new Error(`SVG_INVALID_POINTS: ${tag}`);
    }
    const parts = [`M${nums[0]} ${nums[1]}`];
    for (let i = 2; i < nums.length; i += 2) {
      parts.push(`L${nums[i]} ${nums[i + 1]}`);
    }
    if (tag === 'polygon') parts.push('Z');
    return parts.join(' ');
  }
  throw new Error(`SVG_UNSUPPORTED_SHAPE: ${tag}`);
}

export function countPathCommands(d) {
  const matches = d.match(/[a-zA-Z]/g);
  return matches ? matches.length : 0;
}

/**
 * Strict character-level XML parser and SVG validator (Design §5 + V-198).
 * Never inserts raw SVG markup into the DOM; extracts validated path commands only.
 */
export function parseAndValidateSvg(svgText) {
  if (typeof svgText !== 'string') throw new Error('SVG_INVALID_TYPE');
  const byteLen = new TextEncoder().encode(svgText).length;
  if (byteLen > 32 * 1024) throw new Error(`SVG_TOO_LARGE: ${byteLen} bytes > 32768`);

  const lower = svgText.toLowerCase();
  if (lower.includes('<!doctype') || lower.includes('<!entity') || lower.includes('<![cdata[')) {
    throw new Error('SVG_FORBIDDEN_CONSTRUCT: DOCTYPE/ENTITY/CDATA');
  }

  let i = 0;
  const len = svgText.length;
  const stack = [];
  let rootSeen = false;
  let viewBox = null;
  const shapes = [];
  let commandCount = 0;

  while (i < len) {
    const ch = svgText[i];
    if (ch === '<') {
      if (svgText.startsWith('<!--', i)) {
        const end = svgText.indexOf('-->', i + 4);
        if (end < 0) throw new Error('SVG_MALFORMED_COMMENT');
        i = end + 3;
        continue;
      }
      if (svgText.startsWith('<?', i)) {
        const end = svgText.indexOf('?>', i + 2);
        if (end < 0) throw new Error('SVG_MALFORMED_PI');
        const piBody = svgText.slice(i + 2, end).trim();
        if (!/^xml\s/i.test(piBody)) throw new Error('SVG_FORBIDDEN_CONSTRUCT: processing-instruction');
        i = end + 2;
        continue;
      }
      if (svgText[i + 1] === '/') {
        const end = svgText.indexOf('>', i + 2);
        if (end < 0) throw new Error('SVG_MALFORMED_END_TAG');
        const closeName = svgText.slice(i + 2, end).trim();
        const top = stack.pop();
        if (!top || top.tag !== closeName) {
          throw new Error(`SVG_MISMATCHED_TAG: expected ${top?.tag ?? 'none'}, got ${closeName}`);
        }
        i = end + 1;
        continue;
      }
      if (svgText[i + 1] === '!') {
        throw new Error('SVG_FORBIDDEN_CONSTRUCT: declaration');
      }

      i++;
      let nameEnd = i;
      while (nameEnd < len && !/[\s/>]/.test(svgText[nameEnd])) nameEnd++;
      const tag = svgText.slice(i, nameEnd);
      if (!tag) throw new Error('SVG_MALFORMED_TAG');
      if (tag.includes(':')) {
        throw new Error(`SVG_FORBIDDEN_NAMESPACE_ELEMENT: ${tag}`);
      }
      if (!ALLOWED_ELEMENTS.has(tag)) {
        throw new Error(`SVG_FORBIDDEN_ELEMENT: ${tag}`);
      }
      if (!rootSeen) {
        if (tag !== 'svg') throw new Error(`SVG_ROOT_MUST_BE_SVG: got ${tag}`);
        rootSeen = true;
      } else if (tag === 'svg') {
        throw new Error('SVG_NESTED_SVG_FORBIDDEN');
      }

      i = nameEnd;
      const attrs = {};
      let selfClosing = false;
      while (i < len) {
        while (i < len && /\s/.test(svgText[i])) i++;
        if (i >= len) throw new Error('SVG_UNTERMINATED_TAG');
        if (svgText[i] === '>') {
          i++;
          break;
        }
        if (svgText[i] === '/' && svgText[i + 1] === '>') {
          selfClosing = true;
          i += 2;
          break;
        }
        let attrStart = i;
        while (i < len && !/[\s=/>]/.test(svgText[i])) i++;
        const attrName = svgText.slice(attrStart, i);
        if (!attrName) throw new Error('SVG_MALFORMED_ATTR');
        while (i < len && /\s/.test(svgText[i])) i++;
        if (svgText[i] !== '=') throw new Error(`SVG_ATTR_NO_VALUE: ${attrName}`);
        i++;
        while (i < len && /\s/.test(svgText[i])) i++;
        const quote = svgText[i];
        if (quote !== '"' && quote !== "'") throw new Error(`SVG_ATTR_UNQUOTED: ${attrName}`);
        i++;
        const valStart = i;
        const valEnd = svgText.indexOf(quote, valStart);
        if (valEnd < 0) throw new Error(`SVG_ATTR_UNTERMINATED: ${attrName}`);
        const rawVal = svgText.slice(valStart, valEnd);
        i = valEnd + 1;

        const attrLower = attrName.toLowerCase();
        if (attrLower.startsWith('on')) throw new Error(`SVG_FORBIDDEN_ATTRIBUTE: ${attrName}`);
        if (attrLower === 'style' || attrLower === 'href' || attrLower === 'xlink:href' || attrLower.includes(':')) {
          throw new Error(`SVG_FORBIDDEN_ATTRIBUTE: ${attrName}`);
        }
        const geomSet = GEOMETRY_ATTRS[tag];
        const allowed = geomSet.has(attrName) || (tag !== 'title' && tag !== 'desc' && COMMON_STYLE_ATTRS.has(attrName));
        if (!allowed) {
          throw new Error(`SVG_FORBIDDEN_ATTRIBUTE: ${attrName} on ${tag}`);
        }
        const val = decodeXmlEntities(rawVal);
        if (/url\s*\(/i.test(val) || /javascript\s*:/i.test(val)) {
          throw new Error(`SVG_FORBIDDEN_VALUE: ${attrName}`);
        }
        if (tag === 'svg' && attrName === 'xmlns' && val !== 'http://www.w3.org/2000/svg') {
          throw new Error(`SVG_INVALID_XMLNS: ${val}`);
        }
        attrs[attrName] = val;
      }

      if (tag === 'svg') {
        const vb = (attrs.viewBox || '').trim().split(/[\s,]+/).map(Number);
        if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n)) || vb[2] <= 0 || vb[3] <= 0) {
          throw new Error('SVG_MISSING_VIEWBOX');
        }
        viewBox = vb;
      }

      if (SHAPE_ELEMENTS.has(tag)) {
        if (shapes.length >= 200) throw new Error('SVG_TOO_MANY_SHAPES: > 200');
        const pathData = shapeToPathData(tag, attrs);
        commandCount += countPathCommands(pathData);
        if (commandCount > 20_000) throw new Error('SVG_TOO_MANY_COMMANDS: > 20000');
        const transforms = stack.map((f) => f.transform).filter(Boolean);
        if (attrs.transform) transforms.push(attrs.transform);
        const opacity = attrs.opacity !== undefined ? Number(attrs.opacity) : 1;
        if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
          throw new Error(`SVG_INVALID_OPACITY: ${attrs.opacity}`);
        }
        shapes.push({ tag, pathData, transforms, opacity });
      }

      if (!selfClosing) {
        stack.push({ tag, transform: attrs.transform || '' });
      }
    } else {
      const nextTag = svgText.indexOf('<', i);
      const chunk = nextTag < 0 ? svgText.slice(i) : svgText.slice(i, nextTag);
      if (chunk.includes('&')) decodeXmlEntities(chunk);
      i = nextTag < 0 ? len : nextTag;
    }
  }

  if (!rootSeen || !viewBox || stack.length !== 0) {
    throw new Error('SVG_INCOMPLETE_DOCUMENT');
  }
  if (shapes.length === 0) {
    throw new Error('SVG_NO_SHAPES');
  }
  return { viewBox, shapes };
}

function mulMat(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function parseTransformList(transforms) {
  let m = [1, 0, 0, 1, 0, 0];
  for (const t of transforms) {
    const ops = t.matchAll(/(translate|scale|rotate|matrix)\s*\(([^)]*)\)/g);
    for (const op of ops) {
      const fn = op[1];
      const args = op[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
      if (args.some((n) => !Number.isFinite(n))) continue;
      if (fn === 'translate') {
        m = mulMat(m, [1, 0, 0, 1, args[0] ?? 0, args[1] ?? 0]);
      } else if (fn === 'scale') {
        const sx = args[0] ?? 1;
        const sy = args[1] ?? sx;
        m = mulMat(m, [sx, 0, 0, sy, 0, 0]);
      } else if (fn === 'rotate') {
        const deg = args[0] ?? 0;
        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        if (args.length >= 3) {
          m = mulMat(m, [1, 0, 0, 1, args[1], args[2]]);
          m = mulMat(m, [c, s, -s, c, 0, 0]);
          m = mulMat(m, [1, 0, 0, 1, -args[1], -args[2]]);
        } else {
          m = mulMat(m, [c, s, -s, c, 0, 0]);
        }
      } else if (fn === 'matrix' && args.length >= 6) {
        m = mulMat(m, args.slice(0, 6));
      }
    }
  }
  return m;
}

/**
 * Flatten SVG path commands into closed/open polylines for coverage calculation and pure-JS testing.
 */
export function flattenPathToPolygons(d, mat = [1, 0, 0, 1, 0, 0]) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || [];
  const polys = [];
  let cur = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let cmd = '';
  let idx = 0;
  const nextNum = () => {
    const v = Number(tokens[idx++]);
    return Number.isFinite(v) ? v : 0;
  };
  const pushPt = (x, y) => {
    const [tx, ty] = applyMat(mat, x, y);
    cur.push([tx, ty]);
  };

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[a-zA-Z]$/.test(tok)) {
      cmd = tok;
      idx++;
      if (cmd === 'Z' || cmd === 'z') {
        if (cur.length > 0) {
          polys.push(cur);
          cur = [];
        }
        cx = sx;
        cy = sy;
        continue;
      }
    }
    if (cmd === 'M' || cmd === 'm') {
      const nx = (cmd === 'm' ? cx : 0) + nextNum();
      const ny = (cmd === 'm' ? cy : 0) + nextNum();
      if (cur.length > 0) {
        polys.push(cur);
        cur = [];
      }
      cx = sx = nx;
      cy = sy = ny;
      pushPt(cx, cy);
      cmd = cmd === 'm' ? 'l' : 'L';
    } else if (cmd === 'L' || cmd === 'l') {
      cx = (cmd === 'l' ? cx : 0) + nextNum();
      cy = (cmd === 'l' ? cy : 0) + nextNum();
      pushPt(cx, cy);
    } else if (cmd === 'H' || cmd === 'h') {
      cx = (cmd === 'h' ? cx : 0) + nextNum();
      pushPt(cx, cy);
    } else if (cmd === 'V' || cmd === 'v') {
      cy = (cmd === 'v' ? cy : 0) + nextNum();
      pushPt(cx, cy);
    } else if (cmd === 'Q' || cmd === 'q') {
      const qx = (cmd === 'q' ? cx : 0) + nextNum();
      const qy = (cmd === 'q' ? cy : 0) + nextNum();
      const ex = (cmd === 'q' ? cx : 0) + nextNum();
      const ey = (cmd === 'q' ? cy : 0) + nextNum();
      for (let s = 1; s <= 4; s++) {
        const t = s / 4;
        const u = 1 - t;
        pushPt(u * u * cx + 2 * u * t * qx + t * t * ex, u * u * cy + 2 * u * t * qy + t * t * ey);
      }
      cx = ex;
      cy = ey;
    } else if (cmd === 'C' || cmd === 'c') {
      const x1 = (cmd === 'c' ? cx : 0) + nextNum();
      const y1 = (cmd === 'c' ? cy : 0) + nextNum();
      const x2 = (cmd === 'c' ? cx : 0) + nextNum();
      const y2 = (cmd === 'c' ? cy : 0) + nextNum();
      const ex = (cmd === 'c' ? cx : 0) + nextNum();
      const ey = (cmd === 'c' ? cy : 0) + nextNum();
      for (let s = 1; s <= 6; s++) {
        const t = s / 6;
        const u = 1 - t;
        pushPt(
          u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex,
          u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey,
        );
      }
      cx = ex;
      cy = ey;
    } else if (cmd === 'A' || cmd === 'a') {
      const rx = Math.abs(nextNum());
      const ry = Math.abs(nextNum());
      nextNum();
      nextNum();
      nextNum();
      const ex = (cmd === 'a' ? cx : 0) + nextNum();
      const ey = (cmd === 'a' ? cy : 0) + nextNum();
      const mx = (cx + ex) / 2;
      const my = (cy + ey) / 2;
      if (rx > 0 && ry > 0) {
        const dx = (ex - cx) / 2;
        const dy = (ey - cy) / 2;
        const dist = Math.hypot(dx, dy) || 1;
        const h = Math.sqrt(Math.max(0, rx * ry - dist * dist));
        pushPt(mx - (dy / dist) * h * 0.5, my + (dx / dist) * h * 0.5);
      }
      pushPt(ex, ey);
      cx = ex;
      cy = ey;
    } else {
      idx++;
    }
  }
  if (cur.length > 0) polys.push(cur);
  return polys;
}

export function computeTileCoverage(parsedSvg, size = 48) {
  const [vx, vy, vw, vh] = parsedSvg.viewBox;
  const scale = Math.min(size / vw, size / vh);
  const ox = (size - vw * scale) / 2 - vx * scale;
  const oy = (size - vh * scale) / 2 - vy * scale;
  const viewMat = [scale, 0, 0, scale, ox, oy];

  const allPolys = [];
  for (const s of parsedSvg.shapes) {
    const shapeMat = mulMat(viewMat, parseTransformList(s.transforms));
    const polys = flattenPathToPolygons(s.pathData, shapeMat);
    for (const p of polys) {
      if (p.length >= 3) allPolys.push(p);
    }
  }

  let covered = 0;
  for (let py = 0; py < size; py++) {
    const y = py + 0.5;
    for (let px = 0; px < size; px++) {
      const x = px + 0.5;
      let inside = false;
      for (const poly of allPolys) {
        for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
          const [xi, yi] = poly[a];
          const [xj, yj] = poly[b];
          const hit = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
          if (hit) inside = !inside;
        }
      }
      if (inside) covered++;
    }
  }
  return covered / (size * size);
}

const SPEC_KEYS = new Set(['format', 'id', 'label', 'markAlt', 'licence', 'palette', 'motion']);
const PALETTE_KEYS = new Set(['particles', 'mark', 'bloom']);
const MOTION_KEYS = new Set(['nebula', 'morphMs', 'markFit']);

export function validateDesignSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('DESIGN_INVALID_JSON');
  }
  for (const k of Object.keys(spec)) {
    if (!SPEC_KEYS.has(k)) throw new Error(`DESIGN_UNKNOWN_KEY: ${k}`);
  }
  if (spec.format !== 'rh.orb.design/1') {
    throw new Error(`DESIGN_INVALID_FORMAT: ${spec.format}`);
  }
  if (typeof spec.id !== 'string' || !ID_RE.test(spec.id)) {
    throw new Error(`DESIGN_INVALID_ID: ${spec.id}`);
  }
  for (const field of ['label', 'markAlt']) {
    const val = spec[field];
    if (typeof val !== 'string' || val.trim().length === 0 || val.length > 80 || CONTROL_RE.test(val)) {
      throw new Error(`DESIGN_INVALID_${field.toUpperCase()}`);
    }
  }
  if (spec.licence !== undefined && (typeof spec.licence !== 'string' || CONTROL_RE.test(spec.licence))) {
    throw new Error('DESIGN_INVALID_LICENCE');
  }

  if (!spec.palette || typeof spec.palette !== 'object' || Array.isArray(spec.palette)) {
    throw new Error('DESIGN_MISSING_PALETTE');
  }
  for (const k of Object.keys(spec.palette)) {
    if (!HOST_THEMES.includes(k)) throw new Error(`DESIGN_UNKNOWN_THEME: ${k}`);
  }
  for (const theme of HOST_THEMES) {
    const p = spec.palette[theme];
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      throw new Error(`DESIGN_MISSING_THEME_PALETTE: ${theme}`);
    }
    for (const k of Object.keys(p)) {
      if (!PALETTE_KEYS.has(k)) throw new Error(`DESIGN_UNKNOWN_PALETTE_KEY: ${theme}.${k}`);
    }
    if (!Array.isArray(p.particles) || p.particles.length < 1 || p.particles.length > 5) {
      throw new Error(`DESIGN_INVALID_PARTICLES_COUNT: ${theme}`);
    }
    const stage = STAGE_COLORS[theme];
    p.particles.forEach((col, idx) => {
      const hex = resolveColorSpec(col, theme);
      if (!hex) throw new Error(`DESIGN_INVALID_COLOR: ${theme}.particles[${idx}]=${col}`);
      const ratio = contrastRatio(hex, stage);
      if (ratio < 3.0) {
        throw new Error(`DESIGN_CONTRAST_TOO_LOW: ${theme}.particles[${idx}] (${col} -> ${hex}) vs stage ${stage} = ${ratio.toFixed(2)}:1 < 3.0:1`);
      }
    });
    const markHex = resolveColorSpec(p.mark, theme);
    if (!markHex) throw new Error(`DESIGN_INVALID_COLOR: ${theme}.mark=${p.mark}`);
    const markRatio = contrastRatio(markHex, stage);
    if (markRatio < 3.0) {
      throw new Error(`DESIGN_CONTRAST_TOO_LOW: ${theme}.mark (${p.mark} -> ${markHex}) vs stage ${stage} = ${markRatio.toFixed(2)}:1 < 3.0:1`);
    }
    if (p.bloom !== undefined && typeof p.bloom !== 'boolean') {
      throw new Error(`DESIGN_INVALID_BLOOM: ${theme}`);
    }
  }

  if (!spec.motion || typeof spec.motion !== 'object' || Array.isArray(spec.motion)) {
    throw new Error('DESIGN_MISSING_MOTION');
  }
  for (const k of Object.keys(spec.motion)) {
    if (!MOTION_KEYS.has(k)) throw new Error(`DESIGN_UNKNOWN_MOTION_KEY: ${k}`);
  }
  if (spec.motion.nebula !== 'spiral' && spec.motion.nebula !== 'cloud') {
    throw new Error(`DESIGN_INVALID_NEBULA: ${spec.motion.nebula}`);
  }
  if (typeof spec.motion.morphMs !== 'number' || !Number.isFinite(spec.motion.morphMs) || spec.motion.morphMs < 800 || spec.motion.morphMs > 3000) {
    throw new Error(`DESIGN_INVALID_MORPH_MS: ${spec.motion.morphMs}`);
  }
  if (typeof spec.motion.markFit !== 'number' || !Number.isFinite(spec.motion.markFit) || spec.motion.markFit < 0.4 || spec.motion.markFit > 0.8) {
    throw new Error(`DESIGN_INVALID_MARK_FIT: ${spec.motion.markFit}`);
  }
  return spec;
}

export function validateDesignBundle(spec, svgText) {
  const validSpec = validateDesignSpec(spec);
  const svg = parseAndValidateSvg(svgText);
  const coverage = computeTileCoverage(svg, 48);
  if (coverage < 0.06) {
    throw new Error(`MARK_TOO_SPARSE: ${(coverage * 100).toFixed(1)}% < 6.0% of 48px tile`);
  }
  return { ...validSpec, svg, coverage };
}
