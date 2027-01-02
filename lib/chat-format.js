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

// Keep website chat replies readable even when the model returns one dense paragraph.
// Only whitespace changes, apart from sentence punctuation immediately after a sign-up link.
export function formatFrontDeskReply(input) {
  const source = String(input || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return source;
  let text = source.replace(/https?:\/\/[^\s<>"']+/gi, (raw, offset, all) => {
    if (offset > 0 && /[A-Za-z0-9_\/@:-]/.test(all.charAt(offset - 1))) return raw;
    let url = raw, suffix = '';
    while (url && /[.,!?;:)\]]/.test(url.slice(-1))) {
      const c = url.slice(-1);
      if (c === ')' && url.split(')').length <= url.split('(').length) break;
      suffix = c + suffix;
      url = url.slice(0, -1);
    }
    let path = '';
    try { path = new URL(url).pathname; } catch { return raw; }
    if (!/(?:^|\/)(?:sign-?up|register)(?:\/|$)/i.test(path)) return raw;
    // A full stop or comma after the link is not needed when the link stands alone.
    if (/^[.,]$/.test(suffix)) suffix = '';
    return '\n\n' + url + suffix + '\n\n';
  });

  const out = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) { out.push(''); continue; }
    if (/^\s*(?:[-*•]|\d+[.)])\s/.test(rawLine)) { out.push(line); continue; }
    const sentences = [];
    let start = 0;
    const boundary = /[.!?।]+["'”’)\]]*\s+(?=[^\s])/g;
    let m;
    while ((m = boundary.exec(line))) {
      const sentence = line.slice(start, m.index + m[0].length).trim();
      // Do not split common abbreviations or initials.
      if (/(?:^|\s)(?:e\.g\.|i\.e\.|mr\.|mrs\.|ms\.|dr\.|vs\.|etc\.|a\.m\.|p\.m\.|[A-Z]\.)$/i.test(sentence)) continue;
      sentences.push(sentence);
      start = m.index + m[0].length;
    }
    if (start < line.length) sentences.push(line.slice(start).trim());
    const grouped = [];
    let current = [];
    for (const sentence of sentences) {
      current.push(sentence);
      if (current.length === 2) { grouped.push(current.join(' ')); current = []; }
    }
    if (current.length) grouped.push(current.join(' '));
    if (grouped.length <= 1) out.push(line);
    else out.push(grouped.join('\n\n'));
  }
  text = out.join('\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
  return text;
}
