// Safe, self-contained renderer. Its source is also sent to browsers inside the chat widget.
// The whole message is escaped before any formatting is added.
export function renderChatMessage(input, options) {
  var extended = Boolean(options && options.extended);
  var inlineOnly = Boolean(options && options.inlineSingle);
  var escape = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var decode = function (s) {
    return s.replace(/&(?:amp|lt|gt|quot|#39);/g, function (e) {
      return { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }[e];
    });
  };
  var safe = escape(input).replace(/\r\n?/g, '\n');

  function trimUrl(url) {
    var round = 0, square = 0;
    for (var k = 0; k < url.length; k++) {
      var ch = url.charAt(k);
      if (ch === '(') round++;
      else if (ch === ')') round--;
      else if (ch === '[') square++;
      else if (ch === ']') square--;
    }
    var end = url.length;
    while (end > 0) {
      var c = url.charAt(end - 1);
      if (/[.,!?;:*_}\u2019\u201d\u2026\u0964]/.test(c)) { end--; continue; }
      if (c === ')' && round < 0) { round++; end--; continue; }
      if (c === ']' && square < 0) { square++; end--; continue; }
      break;
    }
    return url.slice(0, end);
  }

  // Bold is recognised in the escaped line, then split into pieces. URLs are recognised on the
  // decoded text of each piece only to find boundaries; every output piece is escaped again.
  function links(escaped) {
    var text = decode(escaped);
    var re = /https?:\/\/[^\s"<>'\x60]+/gi;
    var out = '', last = 0, m;
    while ((m = re.exec(text))) {
      var i = m.index;
      if (i > 0 && /[A-Za-z0-9_\/@:-]/.test(text.charAt(i - 1))) continue;
      var rawUrl = m[0];
      if (codeMarker && rawUrl.indexOf(codeMarker) >= 0) rawUrl = rawUrl.slice(0, rawUrl.indexOf(codeMarker));
      if (!rawUrl) continue;
      var url = trimUrl(rawUrl);
      var decodedUrl;
      try {
        decodedUrl = new URL(url);
      } catch (e) { continue; }
      if (decodedUrl.protocol !== 'http:' && decodedUrl.protocol !== 'https:') continue;
      out += styled(escape(text.slice(last, i)));
      out += '<a href="' + escape(decodedUrl.href) + '" target="_blank" rel="noopener noreferrer">' + escape(url) + '</a>';
      last = i + url.length;
    }
    return out + styled(escape(text.slice(last)));
  }

  function styled(escaped) {
    if (!options || !options.italics) return escaped;
    return escaped.replace(/(^|[^*\w])\*(?![\s*])([^*\n]+?)\*(?!\*)/g, '$1<i>$2</i>');
  }

  function plain(escaped, inBold) {
    if (inBold) return links(escaped);
    var out = '', at = 0;
    while (at < escaped.length) {
      var start = escaped.indexOf('**', at);
      if (start < 0) break;
      var end = escaped.indexOf('**', start + 2);
      if (end < 0) break;
      var inner = escaped.slice(start + 2, end);
      if (inner.trim()) {
        out += links(escaped.slice(at, start)) + '<strong>' + links(inner) + '</strong>';
        at = end + 2;
      } else {
        out += links(escaped.slice(at, end));
        at = end;
      }
    }
    return out + links(escaped.slice(at));
  }

  var codeMarker = '';
  function inline(escaped) {
    if (!extended || escaped.indexOf('\x60') < 0) return plain(escaped, false);
    var used = new Set(Array.from(escaped));
    var n = 0xE000;
    while (used.has(String.fromCharCode(n))) n++;
    codeMarker = String.fromCharCode(n);
    var codes = [], masked = '', at = 0;
    while (at < escaped.length) {
      var start = escaped.indexOf('\x60', at);
      if (start < 0) break;
      var end = escaped.indexOf('\x60', start + 1);
      if (end < 0) break;
      if (end > start + 1) {
        masked += escaped.slice(at, start) + codeMarker + codes.length + codeMarker;
        codes.push('<code>' + escaped.slice(start + 1, end) + '</code>');
        at = end + 1;
      } else {
        masked += escaped.slice(at, start + 1);
        at = start + 1;
      }
    }
    masked += escaped.slice(at);
    var result = plain(masked, false);
    var parts = result.split(codeMarker);
    codeMarker = '';
    var out = parts[0];
    for (var i = 1; i < parts.length; i += 2) out += codes[Number(parts[i])] + (parts[i + 1] || '');
    return out;
  }

  function items(line) {
    var m;
    if ((m = line.match(/^\s*- (.*)$/))) return { type: 'ul', text: m[1] };
    if (extended && (m = line.match(/^\s*[*•]\s(.*)$/))) return { type: 'ul', text: m[1] };
    if (extended && (m = line.match(/^\s*(\d+)[.)]\s(.*)$/))) return { type: 'ol', text: m[2], start: Number(m[1]) };
    return null;
  }

  var lines = safe.split('\n');
  if (!safe.trim()) return '';
  var nonEmpty = lines.filter(function (l) { return l.trim(); });
  if (inlineOnly && nonEmpty.length === 1 && !items(nonEmpty[0]) && !/^#{1,4}\s/.test(nonEmpty[0])) return inline(nonEmpty[0]);

  var html = '', para = [], list = null;
  function closePara() {
    if (para.length) { html += '<p>' + para.map(inline).join('<br>') + '</p>'; para = []; }
  }
  function closeList() {
    if (list) { html += '</' + list + '>'; list = null; }
  }
  for (var n = 0; n < lines.length; n++) {
    var line = lines[n], item, heading;
    if (!line.trim()) { closePara(); closeList(); continue; }
    if ((item = items(line))) {
      closePara();
      if (list !== item.type) {
        closeList();
        html += item.type === 'ol' && item.start > 1 ? '<ol start="' + Number(item.start) + '">' : '<' + item.type + '>';
        list = item.type;
      }
      html += '<li>' + inline(item.text) + '</li>';
    } else if (extended && (heading = line.match(/^#{1,4}\s(.*)$/))) {
      closePara(); closeList();
      html += '<h4>' + inline(heading[1].trim()) + '</h4>';
    } else {
      closeList();
      para.push(line);
    }
  }
  closePara(); closeList();
  return html;
}

// Keep website chat replies readable even when a saved answer or the model returns one dense paragraph.
function listSegments(s) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (!depth && (c === ',' || c === ';') && /\s/.test(s[i + 1] || '')) {
      parts.push({ text: s.slice(start, i).trim(), sep: c, end: i + 1 });
      start = i + 1;
    }
  }
  parts.push({ text: s.slice(start).trim(), sep: '', end: s.length });
  return parts;
}

function bulletizeSentence(sentence) {
  if (!sentence || /^ECHO |[{}]/.test(sentence)) return null;
  let prefix = '', body = sentence;
  const lead = body.match(/^(yes|no|sure|certainly|of course|okay|ok|hi|hello|hey)[,!]\s+/i);
  if (lead) { prefix = lead[0].trim(); body = body.slice(lead[0].length); }
  const parts = listSegments(body);
  if (parts.length < 2) return null;

  let end = -1, items = [];
  for (let j = 2; j < parts.length; j++) {
    if (/^(?:and|or)\s+/i.test(parts[j].text)) {
      end = j;
      items = parts.slice(0, j).map((p) => p.text);
      items.push(parts[j].text.replace(/^(?:and|or)\s+/i, ''));
      break;
    }
  }
  if (end < 0) {
    for (let j = 1; j < parts.length; j++) {
      const p = parts[j].text;
      // A closing conjunction without an Oxford comma.
      let depth = 0, cut = null;
      for (let i = 0; i < p.length; i++) {
        if (p[i] === '(' || p[i] === '[') depth++;
        else if (p[i] === ')' || p[i] === ']') depth = Math.max(0, depth - 1);
        if (!depth && /\s/.test(p[i])) {
          const m = p.slice(i).match(/^\s+(?:and|or)\s+/i);
          if (m) { cut = { i, len: m[0].length }; break; }
        }
      }
      if (cut) {
        const candidate = [...parts.slice(0, j).map((x) => x.text), p.slice(0, cut.i).trim(), p.slice(cut.i + cut.len).trim()];
        if (candidate.length >= 3) { end = j; items = candidate; break; }
      }
    }
  }
  if (end < 0 || items.length < 3) return null;

  const first = items[0];
  let cutAt = -1, itemAt = -1;
  const colon = /:\s+(?=\S)/g;
  let m;
  while ((m = colon.exec(first))) { cutAt = m.index; itemAt = m.index + m[0].length; }
  if (cutAt < 0) {
    const markers = /\b(including|includes|include|such as|like|offers|offer|offering|supports|support|provides|provide|featuring|features|has|have|for|with|about|at|of|to|in|into|from|on|invent|share|send|collect|bring|manage|use|sell|accept|open|get|can|could|please|need|automate|handle|create|build|speak|visit|cover|serve|buy|choose|select|upload|never)\b/gi;
    while ((m = markers.exec(first))) {
      const before = first.slice(0, m.index);
      const depth = (before.match(/[(\[]/g) || []).length - (before.match(/[)\]]/g) || []).length;
      if (depth > 0) continue;
      const after = first.slice(m.index + m[0].length);
      if (!/^\s+\S/.test(after)) continue;
      cutAt = m.index + m[0].length;
      itemAt = cutAt;
      // "never" is the start of "never invent"; the later verb takes over.
    }
  }
  if (cutAt < 0) return null;

  const intro = first.slice(0, cutAt).trim().replace(/[,;:]$/, '');
  items[0] = first.slice(itemAt).trim();
  if (!intro) return null;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || item.split(/\s+/).length > 12) return null;
    if (/^(?:i|we|you|they|he|she|it|there|then|so|but|because|if|when|while)\b/i.test(item)) return null;
  }

  let tail = end < parts.length - 1 ? body.slice(parts[end].end).trim() : '';
  const last = items.length - 1;
  items[last] = items[last].replace(/[.;,]+$/, '').trim();
  // "clinics, salons, coaching centres, or agencies, or tell me your business type..."
  if (tail) tail = tail.charAt(0).toUpperCase() + tail.slice(1);

  const out = [(prefix ? prefix + ' ' : '') + intro + ':', items.map((x) => '- ' + x).join('\n')];
  if (tail) out.push(tail);
  return out.join('\n\n');
}

function splitLongSentence(sentence) {
  if (sentence.length <= 180 || /^ECHO |[{}]/.test(sentence)) return [sentence];
  const re = /;\s+|,\s+(?=(?:and|but|so|while)\s)/gi;
  let m, best = -1, bestEnd = -1, distance = Infinity;
  while ((m = re.exec(sentence))) {
    const before = sentence.slice(0, m.index);
    if ((before.match(/\(/g) || []).length !== (before.match(/\)/g) || []).length) continue;
    const end = m.index + m[0].length;
    if (before.length < 45 || sentence.length - end < 45) continue;
    const d = Math.abs(sentence.length / 2 - m.index);
    if (d < distance) { distance = d; best = m.index; bestEnd = end; }
  }
  if (best < 0) return [sentence];
  return [...splitLongSentence(sentence.slice(0, best + (sentence[best] === ';' ? 1 : 0)).trim()), ...splitLongSentence(sentence.slice(bestEnd).trim())];
}

export function formatFrontDeskReply(input) {
  const source = String(input || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return source;

  // Protect addresses while splitting sentences and lists.
  const urls = [];
  let protectedText = source.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1: $2');
  protectedText = protectedText.replace(/https?:\/\/[^\s<>"']+/gi, (raw, offset, all) => {
    if (offset > 0 && /[A-Za-z0-9_\/@:-]/.test(all.charAt(offset - 1))) return raw;
    let url = raw, suffix = '';
    while (url && /[.,!?;:)\]]/.test(url.slice(-1))) {
      const c = url.slice(-1);
      if (c === ')' && url.split(')').length <= url.split('(').length) break;
      suffix = c + suffix;
      url = url.slice(0, -1);
    }
    try { new URL(url); } catch { return raw; }
    // A full stop or comma after the link is not needed when the link stands alone.
    if (/^[.,]$/.test(suffix)) suffix = '';
    urls.push(url);
    return '\n\n\uE000' + (urls.length - 1) + '\uE001' + suffix + '\n\n';
  });

  const out = [];
  for (const rawLine of protectedText.split('\n')) {
    const line = rawLine.trim();
    if (!line) { out.push(''); continue; }
    if (/^\s*(?:[-*•]|\d+[.)])\s/.test(rawLine) || /^\uE000\d+\uE001/.test(line)) { out.push(line); continue; }
    const sentences = [];
    let start = 0;
    const boundary = /[.!?।]+["'”’)\]]*\s+(?=[^\s])/g;
    let m;
    while ((m = boundary.exec(line))) {
      const sentence = line.slice(start, m.index + m[0].length).trim();
      // Do not split common abbreviations or initials.
      if (/(?:^|\s)(?:e\.g\.|i\.e\.|mr\.|mrs\.|ms\.|dr\.|vs\.|etc\.|incl\.|approx\.|a\.m\.|p\.m\.|[A-Z]\.)$/i.test(sentence)) continue;
      sentences.push(sentence);
      start = m.index + m[0].length;
    }
    if (start < line.length) sentences.push(line.slice(start).trim());

    // Three or more labelled options, such as plans, read better as bullets.
    const labels = [];
    sentences.forEach((s, i) => { if (/^[A-Z][\p{L}\p{N} +&-]{0,30}:\s+\S/u.test(s)) labels.push(i); });

    const grouped = [];
    let current = [];
    const flush = () => { if (current.length) { grouped.push(current.join(' ')); current = []; } };
    const planStart = labels.length >= 3 ? labels[0] : -1;

    for (let i = 0; i < sentences.length; i++) {
      const sentence = sentences[i];
      if (planStart >= 0 && i === planStart) {
        flush();
        const bullets = [];
        for (; i < sentences.length; i++) {
          if (labels.includes(i)) bullets.push('- ' + sentences[i]);
          else bullets[bullets.length - 1] += ' ' + sentences[i];
        }
        grouped.push(bullets.join('\n'));
        break;
      }
      const listed = bulletizeSentence(sentence);
      if (listed) { flush(); grouped.push(listed); continue; }
      for (const piece of splitLongSentence(sentence)) {
        if (current.length && (current.join(' ').length + piece.length + 1 > 220)) flush();
        current.push(piece);
        if (current.length === 2) flush();
      }
    }
    flush();
    if (grouped.length <= 1) out.push(grouped[0] || line);
    else out.push(grouped.join('\n\n'));
  }
  const text = out.join('\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
  return text.replace(/\uE000(\d+)\uE001/g, (_, i) => urls[Number(i)]);
}

// The widget also formats its own fallback notices, so it carries the same formatter.
export function frontDeskFormatterSource() {
  return [listSegments, bulletizeSentence, splitLongSentence, formatFrontDeskReply].map((fn) => fn.toString()).join(String.fromCharCode(10)) + String.fromCharCode(10);
}
