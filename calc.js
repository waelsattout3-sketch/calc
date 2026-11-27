// منطق الآلة الحاسبة (ما في أي شي متعلق بالدردشة هون)
(function (root) {
  const OPS = '+−×÷';

  function create() { return { expr: '', hist: '', done: false }; }

  // الرقم الحالي بآخر العملية (مع إشارة سالب إذا موجودة)
  function currentNumber(expr) {
    const m = expr.match(/(?:^|[+−×÷])(-?[\d.]*)$/);
    return m ? m[1] : '';
  }

  function press(s, k) {
    s = Object.assign({}, s);
    if (/^\d$/.test(k)) {
      if (s.done) { s.expr = ''; s.hist = ''; s.done = false; }
      if (s.expr.length >= 40) return s;
      const cur = currentNumber(s.expr);
      if (cur === '0') s.expr = s.expr.slice(0, -1) + k;
      else if (cur === '-0') s.expr = s.expr.slice(0, -1) + k;
      else s.expr += k;
      return s;
    }
    if (k === '.') {
      if (s.done) { s.expr = '0.'; s.hist = ''; s.done = false; return s; }
      const cur = currentNumber(s.expr);
      if (cur.includes('.')) return s;
      s.expr += (cur === '' || cur === '-') ? '0.' : '.';
      return s;
    }
    if (OPS.includes(k)) {
      s.done = false;
      if (s.expr === 'Error') s.expr = '';
      if (s.expr === '' || s.expr === '-') { if (k === '−') s.expr = '-'; return s; }
      const last = s.expr.slice(-1);
      if (last === '-' && OPS.includes(s.expr.slice(-2, -1))) return s; // بعد سالب أحادي
      if (OPS.includes(last)) {
        if (k === '−' && (last === '×' || last === '÷')) { s.expr += '-'; return s; }
        s.expr = s.expr.slice(0, -1) + k; return s;
      }
      s.expr += k;
      return s;
    }
    if (k === '%') {
      const cur = currentNumber(s.expr);
      const v = parseFloat(cur);
      if (cur === '' || isNaN(v)) return s;
      s.expr = s.expr.slice(0, s.expr.length - cur.length) + format(v / 100);
      s.done = false;
      return s;
    }
    if (k === 'back') {
      if (s.done) return create();
      s.expr = s.expr.slice(0, -1);
      return s;
    }
    if (k === 'AC') return create();
    return s;
  }

  // حساب العملية مع أولوية الضرب والقسمة
  function evaluate(expr) {
    const toks = [];
    let i = 0, wantNum = true;
    while (i < expr.length) {
      if (wantNum) {
        let j = i;
        if (expr[j] === '-') j++;
        while (j < expr.length && /[\d.]/.test(expr[j])) j++;
        const t = expr.slice(i, j);
        if (t === '' || t === '-' || t === '.' || t === '-.') return NaN;
        toks.push(parseFloat(t));
        i = j; wantNum = false;
      } else {
        if (!OPS.includes(expr[i])) return NaN;
        toks.push(expr[i]); i++; wantNum = true;
      }
    }
    if (toks.length === 0) return NaN;
    if (typeof toks[toks.length - 1] === 'string') toks.pop(); // عملية بآخرها إشارة
    // ضرب وقسمة أول
    const st = [toks[0]];
    for (let n = 1; n < toks.length; n += 2) {
      const op = toks[n], b = toks[n + 1];
      if (op === '×') st.push(st.pop() * b);
      else if (op === '÷') { if (b === 0) return NaN; st.push(st.pop() / b); }
      else st.push(op, b);
    }
    let r = st[0];
    for (let n = 1; n < st.length; n += 2) r = st[n] === '+' ? r + st[n + 1] : r - st[n + 1];
    return r;
  }

  function format(v) {
    if (!isFinite(v)) return 'Error';
    let s = String(parseFloat(v.toPrecision(12)));
    if (s.length > 14) s = v.toExponential(6).replace(/\.?0+e/, 'e');
    return s;
  }

  // تحويل الكود لصيغة موحدة للمقارنة: 1+2+8
  function normalize(expr) {
    return String(expr).replace(/\s/g, '').replace(/−/g, '-').replace(/×/g, '*').replace(/÷/g, '/');
  }

  // تنفيذ "=" كحساب عادي
  function equals(s) {
    if (s.expr === '' || s.done) return s;
    const v = evaluate(s.expr);
    return { expr: isNaN(v) ? 'Error' : format(v), hist: s.expr + ' =', done: true };
  }

  root.Calc = { create, press, evaluate, format, normalize, equals };
  if (typeof module !== 'undefined') module.exports = root.Calc;
})(typeof window !== 'undefined' ? window : globalThis);
