(function () {
  var data = window.SITE;
  var app = document.getElementById('app');
  var nav = document.getElementById('topnav');
  var current = null;
  var pendingJump = null;
  var spyHandler = null;
  var NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  var homeKind = 'all';
  var homeTerm = 'all';

  /* ---------------- 工具 ---------------- */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function norm(s) {
    return String(s).replace(/\s+/g, '').toLowerCase()
      .replace(/（/g, '(').replace(/）/g, ')')
      .replace(/[−－–]/g, '-');
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  // 把文本里的 [[a, b], [c, d]] 渲染成带括号的矩阵
  function mat(s) {
    return s.replace(/\[((?:\[[^\]]+\]\s*,?\s*)+)\]/g, function (m, inner) {
      var rows = inner.match(/\[[^\]]+\]/g);
      if (!rows || rows.length < 2) return m;
      var n = rows[0].slice(1, -1).split(',').length;
      var cells = rows.map(function (r) {
        return r.slice(1, -1).split(',').map(function (x) { return '<i>' + x.trim() + '</i>'; }).join('');
      }).join('');
      return '<span class="mat"><b class="mb">(</b><span class="mg" style="grid-template-columns:repeat(' + n + ',auto)">' + cells + '</span><b class="mb">)</b></span>';
    });
  }

  // 数学上标 / 下标：支持 e^{2t}、x_{n+1}、e^(2t)，以及裸写的 e^t、x_n、l_ij
  // 输入必须是已转义的文本；花括号 / 圆括号支持嵌套，括号内的内容会递归处理
  function rich(s) {
    s = String(s);
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '^' || ch === '_') {
        var tag = ch === '^' ? 'sup' : 'sub';
        var next = s.charAt(i + 1);
        var body = null, end = i + 1;
        if (next === '{' || next === '(') {
          var open = next, close = next === '{' ? '}' : ')';
          var depth = 1, j = i + 2;
          for (; j < s.length; j++) {
            if (s.charAt(j) === open) depth++;
            else if (s.charAt(j) === close) { depth--; if (!depth) break; }
          }
          if (j < s.length) { body = s.slice(i + 2, j); end = j + 1; }
        } else if (next) {
          var mc = ch === '_'
            ? /^(?:[A-Za-z]+|[0-9])/.exec(s.slice(i + 1))
            : /^[A-Za-z0-9\u0370-\u03ff\u221e\u2032]/.exec(s.slice(i + 1));
          if (mc) { body = mc[0]; end = i + 1 + mc[0].length; }
        }
        if (body) {
          out += '<' + tag + '>' + rich(body) + '</' + tag + '>';
          i = end - 1;
          continue;
        }
      }
      out += ch;
    }
    return out;
  }

  function fmt(s) { return mat(rich(esc(s))); }

  var srLive = document.getElementById('srLive');
  var liveTimer = null;
  function announce(msg) {
    if (!srLive) return;
    window.clearTimeout(liveTimer);
    srLive.textContent = '';
    liveTimer = window.setTimeout(function () { srLive.textContent = msg; }, 60);
  }

  /* ---------------- 数据访问 ---------------- */
  function quizOf(c) {
    var p = window.PREDICT && window.PREDICT[c.id];
    if (p && p.quiz && p.quiz.length) return p.quiz;
    return c.quiz || [];
  }

  function basisOf(c) {
    var p = window.PREDICT && window.PREDICT[c.id];
    if (p && p.basis) return p.basis;
    return '该科目尚未录入真卷，以下是示例练习题（非本校真题）；录入真卷后会按考点热度重新生成整套预测题。';
  }

  function paperCount(c) { return (c.papers || []).length; }

  function totalQuestions(c) {
    var tp = (window.TEXTPAPERS && window.TEXTPAPERS[c.id]) || [];
    var n = 0;
    tp.forEach(function (p) {
      (p.groups || []).forEach(function (g) { n += (g.qs || []).length; });
    });
    // 原卷照片版真题册没有逐题文字数据：按 papers 里的题数计数（qCount 优先）
    if (!n && c.papers) c.papers.forEach(function (p) { n += (p.qCount || (p.items || []).length); });
    return n;
  }

  function yearsOf(c) {
    var ys = (c.papers || []).map(function (p) {
      var m = String(p.name).match(/(\d{4})/);
      return m ? m[1] : null;
    }).filter(Boolean);
    return ys.join(' / ');
  }

  function pdfOf(c) {
    return c.pdf || ('papers/' + c.id + '-exam-book.pdf');
  }

  // 真题册网页版（与 PDF 同一份内容，站内直接翻开，不依赖 PDF 阅读器）
  function bookOf(c) {
    return c.book || ('papers/' + c.id + '-exam-book.html');
  }

  function heat(course) {
    var map = {};
    (course.papers || []).forEach(function (p) {
      var seen = {};
      p.items.forEach(function (it) {
        if (!map[it.kp]) map[it.kp] = { kp: it.kp, sets: 0, score: 0 };
        if (!seen[it.kp]) { map[it.kp].sets += 1; seen[it.kp] = true; }
        map[it.kp].score += it.score;
      });
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return b.score - a.score; });
  }

  function storeKey(id) { return 'pred-v1-' + id; }
  function getState(id) {
    try { return JSON.parse(localStorage.getItem(storeKey(id))) || {}; } catch (e) { return {}; }
  }
  function setState(id, st) {
    try { localStorage.setItem(storeKey(id), JSON.stringify(st)); } catch (e) { /* ignore */ }
  }

  /* ---------------- 导航 ---------------- */
  var navAll = document.getElementById('navAll');
  var navPop = document.getElementById('navPop');

  function closeNavPop() {
    if (!navPop || navPop.hidden) return;
    navPop.hidden = true;
    if (navAll) navAll.setAttribute('aria-expanded', 'false');
  }
  function renderNavPop() {
    if (!navPop) return;
    navPop.innerHTML = '<p class="np-title">全部科目 · ' + data.courses.length + ' 门</p><div class="np-grid">' +
      data.courses.map(function (c, i) {
        var on = current && current.id === c.id;
        return '<a class="np-item' + (on ? ' on' : '') + '" href="#/course/' + c.id + '"' + (on ? ' aria-current="page"' : '') + '>' +
          '<span class="np-idx">' + pad(i + 1) + '</span><span class="np-name">' + esc(c.name) + '</span></a>';
      }).join('') + '</div>';
  }
  function toggleNavPop() {
    if (!navPop) return;
    if (navPop.hidden) {
      renderNavPop();
      navPop.hidden = false;
      if (navAll) navAll.setAttribute('aria-expanded', 'true');
    } else closeNavPop();
  }
  if (navAll) {
    navAll.addEventListener('click', function (e) { e.stopPropagation(); toggleNavPop(); });
  }
  if (navPop) {
    navPop.addEventListener('click', function (e) { if (e.target.closest('a')) closeNavPop(); });
  }
  document.addEventListener('click', function (e) {
    if (!navPop || navPop.hidden) return;
    if (e.target.closest && (e.target.closest('#navPop') || e.target.closest('#navAll'))) return;
    closeNavPop();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && navPop && !navPop.hidden) { closeNavPop(); if (navAll) navAll.focus(); }
  });

  function renderNav(activeId) {
    nav.innerHTML = data.courses.map(function (c) {
      var on = c.id === activeId;
      return '<a href="#/course/' + c.id + '"' + (on ? ' class="on" aria-current="page"' : '') + '>' + esc(c.name) + '</a>';
    }).join('');
    closeNavPop();
    // 让当前科目在横向导航里自动滚到中间，避免被挤出可视区
    var onEl = nav.querySelector('a.on');
    if (onEl) {
      var nr = nav.getBoundingClientRect();
      var or = onEl.getBoundingClientRect();
      if (nr.width > 0) {
        nav.scrollLeft += (or.left - nr.left) - Math.max(0, (nr.width - or.width) / 2);
      }
    } else {
      nav.scrollLeft = 0;
    }
  }

  /* ---------------- 首页 ---------------- */
  function stat(n, label) {
    return '<div class="st"><b>' + n + '</b><span>' + esc(label) + '</span></div>';
  }
  function step(no, title, text) {
    return '<li><b>' + esc(no) + '</b><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p></li>';
  }

  function courseTerms() {
    var base = ['大一上', '大一下', '大二上', '大二下', '大三上', '大三下', '大四上', '大四下', '研究生'];
    var has = {};
    data.courses.forEach(function (c) { has[c.term] = 1; });
    return base.filter(function (t) { return has[t]; });
  }

  function filteredCourses() {
    return data.courses.map(function (c, i) { return { c: c, i: i }; }).filter(function (o) {
      if (homeKind !== 'all' && o.c.kind !== homeKind) return false;
      if (homeTerm !== 'all' && o.c.term !== homeTerm) return false;
      return true;
    });
  }

  function courseRowsHTML() {
    return filteredCourses().map(function (o) {
      var c = o.c, i = o.i;
      var live = c.status === 'live' && paperCount(c) > 0;
      var kpN = live ? heat(c).length : (c.kps || []).length;
      return '<li><a href="#/course/' + c.id + '">' +
        '<span class="cl-idx">' + pad(i + 1) + '</span>' +
        '<span class="cl-main"><strong>' + esc(c.name) + '</strong><em>' + esc(c.term) + ' · ' + esc(c.kind) + (c.scope ? ' · ' + esc(c.scope) : '') + '</em></span>' +
        '<span class="cl-meta">' + (live ? paperCount(c) + ' 套卷' : '待录卷') + ' · ' + kpN + ' 个考点 · ' + quizOf(c).length + ' 道预测</span>' +
        '<span class="cl-state' + (live ? ' live' : '') + '">' + (live ? '真题已录入' : '知识点地图') + '</span>' +
        '<span class="cl-arrow">→</span>' +
      '</a></li>';
    }).join('');
  }

  function filterRow(label, key, opts, cur) {
    return '<div class="flt-row"><span class="flt-k">' + label + '</span><div class="flt-opts">' +
      opts.map(function (o) {
        return '<button type="button" class="flt' + (o.v === cur ? ' on' : '') + '" data-' + key + '="' + esc(o.v) + '">' + esc(o.t) + '</button>';
      }).join('') +
    '</div></div>';
  }

  function filterBarHTML() {
    var kinds = [{ v: 'all', t: '全部' }, { v: '公共基础', t: '公共基础' }, { v: '专业必修', t: '专业必修' }];
    var terms = [{ v: 'all', t: '全部' }].concat(courseTerms().map(function (t) { return { v: t, t: t }; }));
    return filterRow('类型', 'fk', kinds, homeKind) + filterRow('学期', 'ft', terms, homeTerm);
  }

  function syncFilter() {
    var list = document.getElementById('clList');
    if (!list) return;
    var n = filteredCourses().length, all = data.courses.length;
    list.innerHTML = courseRowsHTML();
    document.getElementById('clCount').textContent = n === all ? '共 ' + all + ' 门' : '筛选出 ' + n + ' / ' + all + ' 门';
    document.getElementById('clEmpty').hidden = n > 0;
    Array.prototype.forEach.call(app.querySelectorAll('#clFilters .flt'), function (b) {
      var on = b.hasAttribute('data-fk') ? b.getAttribute('data-fk') === homeKind : b.getAttribute('data-ft') === homeTerm;
      b.classList.toggle('on', on);
    });
  }

  app.addEventListener('click', function (e) {
    var b = e.target.closest('[data-fk],[data-ft]');
    if (!b) return;
    if (b.hasAttribute('data-fk')) homeKind = b.getAttribute('data-fk');
    if (b.hasAttribute('data-ft')) homeTerm = b.getAttribute('data-ft');
    syncFilter();
  });

  function renderHome() {
    current = null;
    pendingJump = null;
    document.title = '期末复习站 · 西南石油大学';
    renderNav(null);
    clearSpy();

    var totalPapers = 0, totalPred = 0, totalQ = 0;
    var liveTxt = '', waitNames = [];
    data.courses.forEach(function (c) {
      totalPapers += paperCount(c);
      totalPred += quizOf(c).length;
      totalQ += totalQuestions(c);
      if (c.status === 'live' && paperCount(c)) {
        liveTxt += (liveTxt ? '；' : '') + '「' + c.name + '」' + (c.homeNote || ('已录入 ' + paperCount(c) + ' 套真卷'));
      } else {
        waitNames.push(c.name);
      }
    });

    var rows = courseRowsHTML();
    var shown = filteredCourses().length;

    app.innerHTML =
      '<section class="hero">' +
        '<p class="kicker">' + esc(data.school) + ' · 期末复习 · 数据更新 ' + esc(data.updated) + '</p>' +
        '<h1>期末复习站</h1>' +
        '<p class="lede">把历年期末卷拆开来看：先看分值最高的考点，再按题型学方法，然后用 AI 预测题自测，最后对照原卷练手。</p>' +
        '<div class="hero-stats">' +
          stat(data.courses.length, '门科目') + stat(totalPapers, '套本校真卷') + stat(totalPred, '道 AI 预测题') + stat(totalQ, '道真题（收入真题册）') +
        '</div>' +
      '</section>' +
      '<section>' +
        '<div class="sec-head"><span class="sn">目录</span><h2>选择科目</h2><span class="sec-note" id="clCount">' + (shown === data.courses.length ? '共 ' + data.courses.length + ' 门' : '筛选出 ' + shown + ' / ' + data.courses.length + ' 门') + '</span></div>' +
        '<div class="filters" id="clFilters">' + filterBarHTML() + '</div>' +
        '<ol class="course-list" id="clList">' + rows + '</ol>' +
        '<p class="flt-empty" id="clEmpty"' + (shown ? ' hidden' : '') + '>没有同时符合这两个条件的科目，换一个筛选组合试试。</p>' +
      '</section>' +
      '<section>' +
        '<div class="sec-head"><span class="sn">说明</span><h2>怎么用</h2></div>' +
        '<ol class="steps">' +
          step('01', '看考点热度', '按 ' + totalPapers + ' 套卷的累计分值排序，排第一的先看。') +
          step('02', '过题型方法', '一张卡一个题型：识别、步骤、易错、例题。') +
          step('03', '做 AI 预测题', '按真卷考点热度出的原创题，做完立刻判分 + 解析。') +
          step('04', '用真题册练手', '原卷与参考答案整理成真题册，点开即可翻阅，不在页面里展开。') +
        '</ol>' +
      '</section>' +
      '<section class="fb-call">' +
        '<div>' +
          '<h2>发现错误，或者有别的科目真题？</h2>' +
          '<p>通过腾讯问卷提交，站长在后台直接收到：真题、答案、页面有问题都可以反馈；手里有别的科目的本校期末卷（带官方答案更好）也欢迎共享，整理后录入站点。</p>' +
        '</div>' +
        '<div class="fb-call-acts">' +
          '<button type="button" class="fb-btn" data-fb-open data-fb-tab="bug">问题反馈</button>' +
          '<button type="button" class="fb-alt" data-fb-open data-fb-tab="share">共享真题</button>' +
        '</div>' +
      '</section>' +
      '<section class="home-notes">' +
        '<p><b>关于数据</b>　' + liveTxt + '。' + (waitNames.length ? '其余 ' + waitNames.length + ' 门（' + waitNames.join('、') + '）目前只有知识点地图与题型卡，尚未录入试卷，热度表待补。' : '') + '</p>' +
        '<p><b>页面取舍</b>　自测区全部换成按考点热度生成的 AI 预测题；真题卷与参考答案整理成一份 A4 真题册（网页版可翻阅、可打印，附 PDF），页面只放一个入口。</p>' +
        '<p><b>用途与版权</b>　仅供西南石油大学同学期末复习交流使用，非商业用途；题型卡与预测题为整理与原创内容，如涉版权问题请联系删除。</p>' +
      '</section>';
  }

  /* ---------------- 课程页各节 ---------------- */
  function heatSection(c, h) {
    if (!h.length) {
      return '<ul class="kpchips">' + (c.kps || []).map(function (k, i) { return '<li id="kp-' + i + '">' + fmt(k) + '</li>'; }).join('') + '</ul>' +
        '<p class="footnote">还没有录入该科目的试卷：这里先列知识点清单，录入后会自动换成按分值排序的热度表。</p>';
    }
    var max = h[0].score, total = c.papers.length;
    var rows = h.map(function (x, i) {
      var pct = Math.max(4, Math.round(x.score / max * 100));
      var mark = total >= 2 && x.sets === total
        ? '<span class="mark">每套必考</span>'
        : (total >= 2 && x.sets >= 2 ? '<span class="mark mid">高频</span>' : '');
      return '<tr id="kp-' + i + '">' +
        '<td class="idx">' + pad(i + 1) + '</td>' +
        '<td class="kp">' + fmt(x.kp) + mark + '</td>' +
        '<td class="sets">' + x.sets + ' / ' + total + ' 套</td>' +
        '<td class="num">' + x.score + '<small>分</small></td>' +
        '<td class="barcol"><span class="bar"><i style="width:' + pct + '%"></i></span></td>' +
      '</tr>';
    }).join('');
    return '<table class="heat">' +
        '<thead><tr><th>#</th><th>知识点</th><th>出现</th><th class="r">累计分值</th><th class="barcol">占比</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>' +
      '<p class="footnote">' + esc(c.paperNote || ('口径：共 ' + total + ' 套卷，每套满分 100 分；「x / y 套」指该知识点出现在几套卷里，「分」是累计分值。')) + '</p>';
  }

  function cardsSection(c) {
    if (!c.cards || !c.cards.length) return '<p class="pending">还没有题型方法卡。</p>';
    var index = '<nav class="card-idx" aria-label="题型卡目录">' + c.cards.map(function (m, i) {
      return '<button type="button" class="cidx" data-act="card-jump" data-card="card-' + i + '"><span>' + pad(i + 1) + '</span>' + fmt(m.title) + '</button>';
    }).join('') + '</nav>' +
    '<div class="cards-bar"><span>共 ' + c.cards.length + ' 张卡 · 点标题展开或收起</span><button type="button" class="linkbtn" data-act="cards-toggle" data-open="0">全部展开</button></div>';
    return index + '<div class="cards" id="cards">' + c.cards.map(function (m, i) {
      var steps = (m.steps || []).length
        ? '<div class="mcol msteps"><h4>步骤</h4><ol>' + m.steps.map(function (s) { return '<li>' + fmt(s) + '</li>'; }).join('') + '</ol></div>'
        : '';
      var s1 = m.pitfall ? '<div class="mnote pit"><h4>易错</h4><p>' + fmt(m.pitfall) + '</p></div>' : '';
      var s2 = m.example ? '<div class="mnote eg"><h4>例题</h4><p>' + fmt(m.example) + '</p></div>' : '';
      var sides = (s1 || s2) ? '<div class="mcol msides">' + s1 + s2 + '</div>' : '';
      var grid = (steps || sides)
        ? '<div class="mgrid' + (!sides ? ' solo' : '') + '">' + steps + sides + '</div>'
        : '';
      return '<details class="mcard" id="card-' + i + '"' + (i === 0 ? ' open' : '') + '>' +
        '<summary class="mhead"><span class="mno">' + pad(i + 1) + '</span><h3>' + fmt(m.title) + '</h3><span class="mkp">' + fmt(m.kp) + '</span><span class="mchev" aria-hidden="true"></span></summary>' +
        '<div class="mbody">' +
          (m.lead ? '<p class="mlead">' + fmt(m.lead) + '</p>' : '') +
          grid +
        '</div>' +
      '</details>';
    }).join('') + '</div>';
  }

  function planSection(c) {
    return '<ol class="plan">' + c.plan.map(function (p) {
      return '<li><span class="day">' + fmt(p.day) + '</span><span class="what">' + fmt(p.what) + '</span></li>';
    }).join('') + '</ol>';
  }

  function meterHTML(c, qs) {
    var st = getState(c.id);
    var obj = 0, objDone = 0, ok = 0, work = 0, workDone = 0;
    qs.forEach(function (q, i) {
      var a = st[i];
      if (q.type === 'work') { work += 1; if (a && a.revealed) workDone += 1; }
      else { obj += 1; if (a) { objDone += 1; if (a.ok) ok += 1; } }
    });
    var txt = '客观题 <b>' + objDone + '</b> / ' + obj + ' 已答 · 正确 <b>' + ok + '</b>';
    if (work) txt += ' · 解答题已看 <b>' + workDone + '</b> / ' + work;
    return '<span class="meter">' + txt + ' <button type="button" class="linkbtn" data-act="reset">重做</button></span>';
  }

  function qlistHTML(c, qs) {
    var st = getState(c.id);
    var fg = window.PREDICT_FIGS && window.PREDICT_FIGS[c.id];
    return qs.map(function (q, i) {
      var a = st[i];
      var isWork = q.type === 'work';
      var typeLabel = q.type === 'choice' ? '单选' : (isWork ? '解答' : '填空');
      var kp = q.kp ? '<span class="qkp">' + fmt(q.kp) + '</span>' : '';
      var ans = '', res = '';

      var figData = q.fig ? { svg: q.fig, cap: q.figCap } : (fg && fg[i]);
      var fig = figData && figData.svg
        ? '<figure class="qfig">' + figData.svg + (figData.cap ? '<figcaption>' + esc(figData.cap) + '</figcaption>' : '') + '</figure>'
        : '';

      if (isWork) {
        if (a && a.revealed) {
          if (a.open === false) {
            ans = '<div class="workbtn"><button type="button" class="reveal" data-act="reveal" data-i="' + i + '">展开参考解答</button></div>';
          } else {
            res = '<div class="qres sol"><b>参考解答</b><div class="sol-body">' + fmt(q.answer) + '</div>' +
              '<div class="workbtn"><button type="button" class="reveal close" data-act="reveal" data-i="' + i + '">收起参考解答</button></div></div>';
          }
        } else {
          ans = '<div class="workbtn"><button type="button" class="reveal" data-act="reveal" data-i="' + i + '">查看参考解答</button></div>';
        }
      } else if (q.type === 'choice') {
        ans = '<div class="opts">' + q.options.map(function (o, j) {
          var cls = 'opt';
          if (a) {
            if (j === q.answer) cls += ' right';
            else if (a.val === j) cls += ' wrong';
          }
          return '<button type="button" class="' + cls + '" data-act="opt" data-i="' + i + '" data-j="' + j + '"' + (a ? ' disabled' : '') + '>' +
            'ABCD'.charAt(j) + '. ' + fmt(o) + '</button>';
        }).join('') + '</div>';
        if (a) {
          res = '<div class="qres ' + (a.ok ? 'ok' : 'no') + '"><b>' + (a.ok ? '回答正确' : '回答错误') + '</b>　正确答案 ' +
            'ABCD'.charAt(q.answer) + '. ' + fmt(q.options[q.answer]) + '。<span class="fb">' + fmt(q.explain) + '</span></div>';
        }
      } else {
        ans = '<div class="fillbox">' +
          '<input type="text" data-i="' + i + '" value="' + (a ? esc(a.val) : '') + '" placeholder="输入答案" autocomplete="off" ' +
          (a ? 'disabled ' : '') + 'class="' + (a ? (a.ok ? 'right' : 'wrong') : '') + '">' +
          (a ? '' : '<button type="button" class="btn" data-act="check" data-i="' + i + '">提交</button>') +
        '</div>';
        if (a) {
          res = '<div class="qres ' + (a.ok ? 'ok' : 'no') + '"><b>' + (a.ok ? '回答正确' : '回答错误') + '</b>　正确答案 ' +
            fmt(q.display) + '。<span class="fb">' + fmt(q.explain) + '</span></div>';
        }
      }

      return '<article class="q" id="pq-' + i + '" data-q="' + i + '">' +
        '<div class="qhead"><span class="qno">' + pad(i + 1) + '</span><span class="qtype">' + typeLabel + '</span>' + kp + '</div>' +
        '<p class="qtext">' + fmt(q.q) + '</p>' +
        fig + ans + res +
      '</article>';
    }).join('');
  }

  function quizSection(c, qs) {
    return '<div class="quizbar">' +
        '<p class="basis"><b>AI 预测题</b>' + rich(esc(basisOf(c))) + '</p>' +
        '<div id="quizMeter">' + meterHTML(c, qs) + '</div>' +
      '</div>' +
      '<div class="qlist" id="qlist">' + qlistHTML(c, qs) + '</div>';
  }

  function papersSection(c) {
    if (!paperCount(c)) {
      return '<p class="pending">该科目的试卷尚未录入。录入后这里会放一份整理好的真题册（原卷 + 参考答案），页面同样不展开原卷。</p>';
    }
    var title = c.name + ' · 历年真题（' + paperCount(c) + ' 套）';
    var ycnt = (c.papers || []).filter(function (p) { return /\d{4}/.test(String(p.name)); }).length;
    var years = !ycnt
      ? ('共 ' + paperCount(c) + ' 套原卷（照片未显示年级，按顺序编号）')
      : (ycnt === paperCount(c)
        ? (yearsOf(c) + (paperCount(c) > 1 ? ' 级各第一套（共 ' + paperCount(c) + ' 套）' : ' 级第一套'))
        : (yearsOf(c) + ' 级 ' + ycnt + ' 套 + 未显示年级 ' + (paperCount(c) - ycnt) + ' 套（共 ' + paperCount(c) + ' 套）'));
    var sums = (c.papers || []).map(function (p) {
      return (p.items || []).reduce(function (a, it) { return a + (it.score || 0); }, 0);
    });
    var uniq = sums.filter(function (v, i, arr) { return arr.indexOf(v) === i; });
    var scoreTxt = uniq.length === 1
      ? ('每套 ' + uniq[0] + ' 分')
      : ('合计 ' + sums.reduce(function (a, b) { return a + b; }, 0) + ' 分');
    return '<div class="examfile">' +
        '<div class="exfile-icon">真题</div>' +
        '<div class="exfile-body">' +
          '<h3>' + esc(title) + '</h3>' +
          '<p>' + esc(years) + ' · ' + scoreTxt + ' · 共 ' + totalQuestions(c) + ' 题 · ' + esc(c.pdfDesc || '文末附参考答案') + '</p>' +
        '</div>' +
        '<button type="button" class="btn-solid" data-act="open-book" data-book="' + esc(bookOf(c)) + '" data-title="' + esc(title) + '">打开真题册</button>' +
      '</div>' +
      '<p class="footnote">' + (c.photoBook
        ? '原卷照片清晰，真题册直接采用原卷与官方答案原图（不重打文字），不在页面里展开。点「打开真题册」在站内直接翻阅；翻开后右上角可「打印 / 存为 PDF」，点击图片可放大查看。照片存于 <code>papers/' + esc(c.id) + '/</code> 目录。'
        : '原卷已按卷面逐题录入，整理成一份 A4 版式的真题册，不在页面里展开。点「打开真题册」在站内直接翻阅；翻开后右上角可「打印 / 存为 PDF」。真题册文件存于 <code>papers/</code> 目录。') + '</p>';
  }

  /* ---------------- 课程页 ---------------- */
  function renderCourse(id) {
    var c = null;
    data.courses.forEach(function (x) { if (x.id === id) c = x; });
    if (!c) { renderHome(); return; }
    current = c;
    document.title = c.name + ' · 期末复习站';
    renderNav(c.id);
    clearSpy();

    var h = heat(c);
    var live = paperCount(c) > 0;
    var kpN = h.length ? h.length : (c.kps || []).length;
    var qs = quizOf(c);

    var secs = [];
    secs.push({
      id: 'sec-heat', title: '考点热度',
      note: h.length ? '按 ' + c.papers.length + ' 套卷的累计分值排序' : '知识点清单 · 尚未录卷',
      html: heatSection(c, h)
    });
    secs.push({
      id: 'sec-cards', title: '题型方法',
      note: (c.cards || []).length + ' 张卡 · 点标题展开 / 收起',
      html: cardsSection(c)
    });
    if (c.plan && c.plan.length) {
      secs.push({ id: 'sec-plan', title: '考前路线', note: '每天只做当天的事', html: planSection(c) });
    }
    secs.push({
      id: 'sec-quiz', title: 'AI 预测自测',
      note: qs.length + ' 题 · 点选项或填答案立刻判分',
      html: quizSection(c, qs)
    });
    secs.push({
      id: 'sec-papers', title: '真题卷',
      note: live ? '真题册 · 含参考答案' : '待录入',
      html: papersSection(c)
    });

    var tocHTML = secs.map(function (s, i) {
      return '<button type="button" data-target="' + s.id + '"><i>' + NUM[i] + '</i><span>' + esc(s.title) + '</span></button>';
    }).join('');

    var bodyHTML = secs.map(function (s, i) {
      return '<section class="sec" id="' + s.id + '">' +
        '<div class="sec-head"><span class="sn">' + NUM[i] + '</span><h2>' + esc(s.title) + '</h2><span class="sec-note">' + esc(s.note) + '</span></div>' +
        s.html +
      '</section>';
    }).join('');

    app.innerHTML =
      '<div class="course-layout">' +
        '<aside class="toc">' +
          '<a class="back" href="#/">← 全部科目</a>' +
          '<p class="toc-kicker">本页目录</p>' +
          '<nav class="toc-nav" id="tocNav" aria-label="本页目录">' + tocHTML + '</nav>' +
        '</aside>' +
        '<div class="course-main">' +
          '<header class="course-hero">' +
            '<p class="kicker">' + esc(c.term) + ' · ' + esc(c.kind) + (c.scope ? ' · ' + esc(c.scope) : '') + '</p>' +
            '<h1>' + esc(c.name) + '</h1>' +
            '<div class="fold" id="foldIntro"><p class="lede fold-body">' + fmt(c.intro) + '</p>' +
              '<button type="button" class="fold-btn" data-act="fold-toggle" data-fold="foldIntro" aria-expanded="false" aria-controls="foldIntro">展开简介</button></div>' +
            '<ul class="hero-meta">' +
              '<li><b>' + paperCount(c) + '</b>套真卷</li>' +
              '<li><b>' + kpN + '</b>个考点</li>' +
              '<li><b>' + (live ? totalQuestions(c) : 0) + '</b>道真题</li>' +
              '<li><b>' + qs.length + '</b>道预测题</li>' +
            '</ul>' +
          '</header>' +
          '<div class="fold fold-src" id="foldSrc"><p class="datasrc fold-body"><b>数据说明</b>' + rich(esc(c.source)) + ' <button type="button" class="inline-link fb-link" data-fb-open data-fb-tab="bug" data-fb-course="' + esc(c.id) + '">这套真题 / 答案有误？点此反馈</button></p>' +
            '<button type="button" class="fold-btn" data-act="fold-toggle" data-fold="foldSrc" aria-expanded="false" aria-controls="foldSrc">展开数据说明</button></div>' +
          bodyHTML +
        '</div>' +
      '</div>';

    initToc();
    initCards();
    initFolds();

    if (pendingJump) {
      var pj = pendingJump;
      pendingJump = null;
      window.setTimeout(function () { doJump(pj.anchor); }, 70);
    } else if (/quiz/.test(location.hash)) {
      var qsec = document.getElementById('sec-quiz');
      if (qsec) qsec.scrollIntoView();
    } else {
      window.scrollTo(0, 0);
    }
  }

  function refreshQuiz() {
    if (!current) return;
    var qs = quizOf(current);
    var meter = document.getElementById('quizMeter');
    var list = document.getElementById('qlist');
    if (meter) meter.innerHTML = meterHTML(current, qs);
    if (list) list.innerHTML = qlistHTML(current, qs);
  }

  /* ---------------- 自测交互 ---------------- */
  app.addEventListener('click', function (e) {
    var t = e.target.closest('[data-act]');
    if (!t || !current) return;
    var act = t.getAttribute('data-act');
    var id = current.id;
    var qs = quizOf(current);
    var st = getState(id);

    if (act === 'open-book') {
      openBook(t.getAttribute('data-book'), t.getAttribute('data-title'));
      return;
    }
    if (act === 'card-jump') {
      doJump(t.getAttribute('data-card'));
      return;
    }
    if (act === 'cards-toggle') {
      var cardsEl = document.getElementById('cards');
      if (!cardsEl) return;
      var ds = cardsEl.querySelectorAll('details.mcard');
      var allOpen = Array.prototype.every.call(ds, function (d) { return d.open; });
      Array.prototype.forEach.call(ds, function (d) { d.open = !allOpen; });
      syncCardsBar();
      announce(allOpen ? '已收起全部题型卡' : '已展开全部题型卡');
      return;
    }
    if (act === 'fold-toggle') {
      var fold = document.getElementById(t.getAttribute('data-fold'));
      if (!fold) return;
      var opened = fold.classList.toggle('open');
      t.setAttribute('aria-expanded', opened ? 'true' : 'false');
      t.textContent = opened ? '收起' : (fold.id === 'foldIntro' ? '展开简介' : '展开数据说明');
      return;
    }

    if (act === 'opt') {
      var i = +t.getAttribute('data-i');
      var j = +t.getAttribute('data-j');
      if (st[i]) return;
      var okChoice = j === qs[i].answer;
      st[i] = { val: j, ok: okChoice };
      setState(id, st);
      refreshQuiz();
      announce(okChoice ? '回答正确' : '回答错误，正确答案是 ' + 'ABCD'.charAt(qs[i].answer));
    } else if (act === 'check') {
      var idx = +t.getAttribute('data-i');
      if (st[idx]) return;
      var box = t.closest('.q');
      var input = box.querySelector('input');
      var val = input.value;
      if (!val.trim()) { input.focus(); return; }
      var qq = qs[idx];
      var ok = (qq.accept || []).some(function (a) { return norm(a) === norm(val); }) || norm(val) === norm(qq.display || '');
      st[idx] = { val: val, ok: ok };
      setState(id, st);
      refreshQuiz();
      announce(ok ? '回答正确' : '回答错误，正确答案已显示在题目下方');
    } else if (act === 'reveal') {
      var ri = +t.getAttribute('data-i');
      var prev = st[ri];
      if (!prev || !prev.revealed) {
        st[ri] = { val: '', ok: false, revealed: true };
        setState(id, st);
        announce('已显示参考解答');
      } else {
        var willOpen = prev.open === false;
        prev.open = willOpen;
        setState(id, st);
        announce(willOpen ? '已展开参考解答' : '已收起参考解答');
      }
      refreshQuiz();
    } else if (act === 'reset') {
      setState(id, {});
      refreshQuiz();
      announce('已清空本科目的作答记录，可以重做');
    }
  });

  app.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && current) {
      var q = e.target.closest('.q');
      var btn = q && q.querySelector('[data-act="check"]');
      if (btn) { e.preventDefault(); btn.click(); }
    }
  });

  /* ---------------- 手机首屏折叠：简介 / 数据说明 ---------------- */
  var foldHandler = null;
  function initFolds() {
    if (foldHandler) { window.removeEventListener('resize', foldHandler); foldHandler = null; }
    var folds = app.querySelectorAll('.fold');
    if (!folds.length) return;
    var mq = window.matchMedia ? window.matchMedia('(max-width: 720px)') : { matches: false };
    function measure() {
      Array.prototype.forEach.call(folds, function (f) {
        var body = f.querySelector('.fold-body');
        var btn = f.querySelector('.fold-btn');
        f.classList.remove('open');
        if (btn) btn.setAttribute('aria-expanded', 'false');
        if (!mq.matches) {
          f.classList.remove('is-foldable');
          return;
        }
        f.classList.add('is-foldable');
        // 折行后内容没有溢出（短简介）就不显示「展开」按钮
        if (body.scrollHeight <= body.clientHeight + 4) {
          f.classList.remove('is-foldable');
        } else if (btn) {
          btn.textContent = f.id === 'foldIntro' ? '展开简介' : '展开数据说明';
        }
      });
    }
    foldHandler = measure;
    window.addEventListener('resize', foldHandler);
    measure();
  }

  /* ---------------- 题型卡折叠 ---------------- */
  function syncCardsBar() {
    var cards = document.getElementById('cards');
    var btn = document.querySelector('[data-act="cards-toggle"]');
    if (!cards || !btn) return;
    var ds = cards.querySelectorAll('details.mcard');
    var allOpen = ds.length > 0 && Array.prototype.every.call(ds, function (d) { return d.open; });
    btn.textContent = allOpen ? '全部收起' : '全部展开';
    btn.setAttribute('data-open', allOpen ? '1' : '0');
  }
  function initCards() {
    var cards = document.getElementById('cards');
    if (!cards) return;
    cards.addEventListener('toggle', syncCardsBar, true);
    syncCardsBar();
  }

  /* ---------------- 左侧目录 / 手机吸顶目录条：点击定位 + 滚动高亮 ---------------- */
  function initToc() {
    var tocNav = document.getElementById('tocNav');
    if (!tocNav) return;
    var tocEl = document.querySelector('.toc');
    var btns = Array.prototype.slice.call(tocNav.querySelectorAll('[data-target]'));
    var els = btns.map(function (b) { return document.getElementById(b.getAttribute('data-target')); });
    var lastIdx = -1, lastH = -1;

    // 把吸顶目录条的实际高度写进 --toc-h，手机端锚点 scroll-margin-top 才能让开它
    function syncTocH() {
      if (!tocEl) return;
      var h = Math.round(tocEl.getBoundingClientRect().height);
      if (h !== lastH) {
        lastH = h;
        document.documentElement.style.setProperty('--toc-h', h + 'px');
      }
    }

    tocNav.addEventListener('click', function (e) {
      var b = e.target.closest('[data-target]');
      if (!b) return;
      var t = document.getElementById(b.getAttribute('data-target'));
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    function spy() {
      syncTocH();
      var head = document.querySelector('.site-head');
      var headH = head ? head.getBoundingClientRect().height : 58;
      var tocH = (window.innerWidth <= 900 && tocEl) ? tocEl.getBoundingClientRect().height : 0;
      var line = headH + tocH + 90;
      var idx = 0;
      for (var i = 0; i < els.length; i++) {
        if (els[i] && els[i].getBoundingClientRect().top <= line) idx = i;
      }
      if ((window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 4)) idx = els.length - 1;
      if (idx === lastIdx) return;
      lastIdx = idx;
      btns.forEach(function (b, i) { b.classList.toggle('on', i === idx); });
      // 手机目录条装不下全部 5 项时，把当前项横向滚到中间
      if (tocNav.scrollWidth > tocNav.clientWidth + 2 && btns[idx]) {
        var br = btns[idx].getBoundingClientRect();
        var nr = tocNav.getBoundingClientRect();
        var left = tocNav.scrollLeft + (br.left - nr.left) - (nr.width - br.width) / 2;
        left = Math.max(0, left);
        if (tocNav.scrollTo) tocNav.scrollTo({ left: left, behavior: 'smooth' });
        else tocNav.scrollLeft = left;
      }
    }
    spyHandler = spy;
    window.addEventListener('scroll', spyHandler, { passive: true });
    window.addEventListener('resize', spyHandler);
    spy();
    window.setTimeout(function () { if (spyHandler === spy) spy(); }, 250);
  }

  function clearSpy() {
    if (spyHandler) {
      window.removeEventListener('scroll', spyHandler);
      window.removeEventListener('resize', spyHandler);
      spyHandler = null;
    }
    if (foldHandler) {
      window.removeEventListener('resize', foldHandler);
      foldHandler = null;
    }
  }

  /* ---------------- 搜索 ---------------- */
  var searchBox = document.getElementById('search');
  var searchInput = document.getElementById('q');
  var searchPop = document.getElementById('searchPop');
  var searchIndex = null;
  var searchFlat = [];
  var searchAct = -1;
  var TYPE_ORDER = ['科目', '考点', '题型', '预测题', '真题册'];

  function buildIndex() {
    if (searchIndex) return searchIndex;
    var idx = [];
    data.courses.forEach(function (c) {
      idx.push({
        cid: c.id, cname: c.name, type: '科目', title: c.name,
        hay: [c.name, c.term, c.kind, c.scope || '', c.alias || '', '科目', '课程'].join(' ').toLowerCase(),
        show: [c.term, c.kind, c.scope].filter(Boolean).join(' · '), anchor: null
      });

      var h = heat(c);
      var hk = h.length ? h.map(function (x) { return x.kp; }) : (c.kps || []);
      hk.forEach(function (kp, i) {
        idx.push({
          cid: c.id, cname: c.name, type: '考点', title: kp,
          hay: (kp + ' ' + c.name).toLowerCase(),
          show: c.name + (h.length ? ' · 累计 ' + h[i].score + ' 分 / ' + h[i].sets + ' 套' : ' · 知识点'),
          anchor: 'kp-' + i
        });
      });

      (c.cards || []).forEach(function (m, i) {
        idx.push({
          cid: c.id, cname: c.name, type: '题型', title: m.title,
          hay: [m.title, m.kp, m.lead, (m.steps || []).join(' '), m.pitfall, m.example, c.name].join(' ').toLowerCase(),
          show: c.name + (m.kp ? ' · ' + m.kp : ''), anchor: 'card-' + i
        });
      });

      quizOf(c).forEach(function (q, i) {
        idx.push({
          cid: c.id, cname: c.name, type: '预测题', title: q.q,
          hay: [q.q, q.kp || '', (q.options || []).join(' '), q.explain || '', q.display || ''].join(' ').toLowerCase(),
          show: c.name + (q.kp ? ' · ' + q.kp : ' · 预测题'), anchor: 'pq-' + i
        });
      });

      if (paperCount(c)) {
        idx.push({
          cid: c.id, cname: c.name, type: '真题册', title: c.name + ' · 历年真题册（' + paperCount(c) + ' 套）',
          hay: [c.name, '真题', '原卷', '答案', 'pdf'].join(' ').toLowerCase(),
          show: c.name + ' · 原卷 ' + paperCount(c) + ' 套 + 参考答案', anchor: 'sec-papers'
        });
      }
    });
    searchIndex = idx;
    return idx;
  }

  function runSearch(raw) {
    var q = String(raw || '').trim().toLowerCase();
    if (!q) { hideSearch(); return; }
    var terms = q.split(/\s+/);
    var groups = {};
    TYPE_ORDER.forEach(function (o) { groups[o] = []; });

    buildIndex().forEach(function (it) {
      for (var k = 0; k < terms.length; k++) {
        if (it.hay.indexOf(terms[k]) < 0) return;
      }
      if (groups[it.type].length < 5) groups[it.type].push(it);
    });

    var html = '', flat = [], total = 0;
    TYPE_ORDER.forEach(function (o) {
      if (!groups[o].length) return;
      html += '<div class="sp-group">' + o + ' · ' + groups[o].length + '</div>';
      groups[o].forEach(function (it) {
        var fi = flat.length;
        flat.push(it);
        total += 1;
        var title = it.title.length > 44 ? it.title.slice(0, 44) + '…' : it.title;
        html += '<button type="button" class="sp-item" data-sp="' + fi + '">' +
          '<span class="sp-title">' + fmt(title) + '</span>' +
          '<span class="sp-sub">' + esc(it.show) + '</span>' +
        '</button>';
      });
    });

    if (!total) {
      html = '<div class="sp-empty">没有找到「' + esc(raw.trim()) + '」相关的内容。<br>可以试试：积分因子、齐次、朗斯基、基解矩阵、皮卡。</div>';
    } else {
      html += '<div class="sp-foot">共 ' + total + ' 条 · 回车打开第一条 · Esc 关闭</div>';
    }

    searchFlat = flat;
    searchAct = -1;
    searchPop.innerHTML = html;
    searchPop.hidden = false;
    announce(total ? '找到 ' + total + ' 条相关结果' : '没有找到相关结果');
  }

  function hideSearch() {
    searchPop.hidden = true;
    searchAct = -1;
  }

  function moveAct(d) {
    var items = Array.prototype.slice.call(searchPop.querySelectorAll('.sp-item'));
    if (!items.length) return;
    searchAct = (searchAct + d + items.length) % items.length;
    items.forEach(function (el, i) { el.classList.toggle('act', i === searchAct); });
    items[searchAct].scrollIntoView({ block: 'nearest' });
  }

  function openItem(i) {
    var it = searchFlat[i];
    if (!it) return;
    hideSearch();
    searchInput.value = '';
    searchInput.blur();
    if (current && current.id === it.cid) {
      doJump(it.anchor);
    } else {
      pendingJump = it;
      if (location.hash === '#/course/' + it.cid) renderCourse(it.cid);
      else location.hash = '#/course/' + it.cid;
    }
  }

  function doJump(anchor) {
    if (!anchor) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    var el = document.getElementById(anchor);
    if (!el) return;
    // 题型卡是折叠的：跳转前先展开
    if (el.tagName === 'DETAILS') el.open = true;
    else {
      var parentDetails = el.closest ? el.closest('details') : null;
      if (parentDetails) parentDetails.open = true;
    }
    var isSec = anchor.indexOf('sec-') === 0;
    var isCard = anchor.indexOf('card-') === 0;
    el.scrollIntoView({ behavior: 'smooth', block: (isSec || isCard) ? 'start' : 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    window.setTimeout(function () { el.classList.remove('flash'); }, 1900);
  }

  searchInput.addEventListener('input', function () { searchAct = -1; runSearch(this.value); });
  searchInput.addEventListener('focus', function () { if (this.value.trim()) runSearch(this.value); });
  searchInput.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveAct(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveAct(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (searchAct >= 0) openItem(searchAct);
      else if (searchFlat.length) openItem(0);
    } else if (e.key === 'Escape') {
      hideSearch();
      this.blur();
    }
  });
  searchPop.addEventListener('mousedown', function (e) {
    var b = e.target.closest('[data-sp]');
    if (b) { e.preventDefault(); openItem(+b.getAttribute('data-sp')); }
  });
  document.addEventListener('click', function (e) {
    if (!searchBox.contains(e.target)) hideSearch();
  });
  document.addEventListener('keydown', function (e) {
    var el = document.activeElement;
    var tag = (el && el.tagName) || '';
    var typing = tag === 'INPUT' || tag === 'TEXTAREA';
    if (!typing && (!reader || reader.hidden) && (!fb || fb.hidden) && (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'))) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });
  if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) {
    searchInput.placeholder = '搜索科目 / 考点…';
  }

  /* ---------------- 真题册查看器（站内翻阅，不依赖 PDF 阅读器） ---------------- */
  var reader = document.getElementById('reader');
  var readerFrame = document.getElementById('readerFrame');
  var readerTitle = document.getElementById('readerTitle');
  var readerNew = document.getElementById('readerNew');
  var readerPdf = document.getElementById('readerPdf');
  var readerPrint = document.getElementById('readerPrint');
  var readerClose = document.getElementById('readerClose');
  var readerBook = '';

  function probePdf(url, cb) {
    // 只用 HEAD 探测 PDF 是否存在，避免为了「显示下载按钮」把整份 PDF（可达数 MB）GET 下来
    // file:// 下无法探测，直接给出 PDF 链接；HEAD 被拒（405/501）时按存在处理
    if (!window.fetch || location.protocol === 'file:') { cb(true); return; }
    try {
      fetch(url, { method: 'HEAD' }).then(function (r) {
        cb(!!r && (r.ok || r.status === 405 || r.status === 501));
      }).catch(function () { cb(false); });
    } catch (e) { cb(false); }
  }

  function openBook(book, title) {
    if (!reader || !book) return;
    readerBook = book;
    readerTitle.textContent = title || '真题册';
    readerNew.href = book;
    readerPdf.hidden = true;
    var pdf = book.replace(/\.html?$/i, '.pdf');
    readerPdf.href = pdf;
    probePdf(pdf, function (ok) { if (ok && readerBook === book) readerPdf.hidden = false; });
    // 先显示查看器再给 iframe 赋地址：iframe 一出生就有可见视口，册内图片的 loading="lazy" 才会按需加载
    reader.hidden = false;
    document.documentElement.classList.add('reader-open');
    void readerFrame.offsetWidth; // 强制完成布局，确保 iframe 已可见
    window.requestAnimationFrame(function () { if (readerBook === book) readerFrame.src = book; });
    readerClose.focus();
  }

  function closeBook() {
    if (!reader || reader.hidden) return;
    reader.hidden = true;
    readerFrame.src = 'about:blank';
    readerBook = '';
    document.documentElement.classList.remove('reader-open');
  }

  if (reader) {
    readerClose.addEventListener('click', closeBook);
    readerPrint.addEventListener('click', function () {
      try {
        var w = readerFrame.contentWindow;
        var finish = function () {
          try { w.focus(); w.print(); } catch (e2) { window.open(readerBook, '_blank', 'noopener'); }
        };
        // 册内图片按需加载：打印前先把全部图片放出来，否则未滚动到的页会是空白
        if (w.__loadAllImgs) { w.__loadAllImgs(); window.setTimeout(finish, 500); }
        else finish();
      } catch (e) {
        window.open(readerBook, '_blank', 'noopener');
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !reader.hidden) closeBook();
    });
    window.addEventListener('hashchange', closeBook);
  }

  /* ---------------- 反馈与共享真题（接入腾讯问卷：填完站长在腾讯问卷后台直接收到） ---------------- */
  // 站长联系方式：只在问卷打不开时作兜底展示
  var FB_EMAIL = '3204037067@qq.com';
  var FB_QQ = '3204037067';
  // 两份腾讯问卷的发布链接：以后换问卷只改这两行
  var FB_SURVEY = {
    bug: 'https://wj.qq.com/s2/29123341/wliz/',
    share: 'https://wj.qq.com/s2/29123379/q4gu/'
  };

  var fb = document.getElementById('fb');
  var fbBox = fb ? fb.querySelector('.fb-box') : null;
  var fbCtx = document.getElementById('fbCtx');
  var fbTab = 'bug';
  var fbLastFocus = null;
  // 腾讯问卷页面最小宽度约 800px：弹层内容区窄于 920px 时改用「新窗口打开」卡片，避免嵌入后出现横向滚动条
  var fbWide = window.matchMedia ? window.matchMedia('(min-width: 920px)') : { matches: true };
  // 内置预览窗口用无同源（opaque origin）的沙箱 iframe 展示页面，里面存不了 localStorage，第三方腾讯问卷也嵌不进来
  var fbOpaque = (function () {
    if (location.protocol === 'about:') return true;
    try { localStorage.setItem('__fb_t', '1'); localStorage.removeItem('__fb_t'); return false; } catch (e) { return true; }
  })();
  // 旧版「生成文字 + 邮件」留下的本地草稿，已弃用
  try { localStorage.removeItem('fb-draft-v1'); } catch (e) { /* ignore */ }

  // 嵌入不可用（预览窗口 / 加载失败）时：隐藏 iframe 区，显示大按钮卡片，引导在新标签页打开问卷
  function fbShowGo(reason) {
    if (!fb || fb.classList.contains('fb-fallback')) return;
    fb.classList.add('fb-fallback');
    var msg = reason === 'preview'
      ? '当前是内置预览窗口，腾讯问卷不能在这里嵌入显示。点下方按钮在新标签页打开填写，提交后站长照样能收到。'
      : '腾讯问卷在这个窗口里没能加载出来（可能是网络或浏览器拦截）。点下方按钮在新标签页打开填写，提交后站长照样能收到。';
    Array.prototype.forEach.call(fb.querySelectorAll('.fb-go p'), function (p) { p.textContent = msg; });
  }

  // 首次切到某页签且屏幕够宽时才真正加载 iframe；加载过一次后保留页面状态（已填内容不丢）
  function fbFrame(tab) {
    var f = document.getElementById(tab === 'share' ? 'fbFrameShare' : 'fbFrameBug');
    if (!f || fbOpaque || !fbWide.matches || f.getAttribute('src')) return;
    var ld = document.getElementById(tab === 'share' ? 'fbLoadShare' : 'fbLoadBug');
    var loaded = false;
    f.addEventListener('load', function () {
      // 被拦截（CSP / 沙箱）时 iframe 停在 about:blank，但仍会触发 load：这种不算加载成功
      var blank = false;
      try { blank = !f.contentWindow || !f.contentWindow.location || f.contentWindow.location.href === 'about:blank'; } catch (e) { blank = false; }
      if (blank) { fbShowGo('fail'); return; }
      loaded = true;
      f.classList.add('ready');
      if (ld) ld.hidden = true;
    });
    window.setTimeout(function () { if (!loaded) fbShowGo('fail'); }, 12000);
    f.src = f.getAttribute('data-src');
  }

  // 从科目页「这套真题 / 答案有误？点此反馈」进入时，提示用户写明是哪一门
  function fbCtxSet(courseId) {
    if (!fbCtx) return;
    var name = '';
    if (courseId && data && data.courses) {
      for (var i = 0; i < data.courses.length; i++) {
        if (data.courses[i].id === courseId) { name = data.courses[i].name; break; }
      }
    }
    if (!name) { fbCtx.hidden = true; fbCtx.textContent = ''; return; }
    fbCtx.textContent = '你正在反馈《' + name + '》：请在问卷的描述里写明年份 / 套数和题号。';
    fbCtx.hidden = false;
  }

  function fbTabSet(tab) {
    fbTab = tab === 'share' ? 'share' : 'bug';
    Array.prototype.forEach.call(fb.querySelectorAll('[data-fb-tab-btn]'), function (b) {
      var on = b.getAttribute('data-fb-tab-btn') === fbTab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    Array.prototype.forEach.call(fb.querySelectorAll('[data-fb-pane]'), function (p) {
      p.hidden = p.getAttribute('data-fb-pane') !== fbTab;
    });
    fbFrame(fbTab);
  }

  function openFb(opts) {
    if (!fb) return;
    opts = opts || {};
    if (typeof hideSearch === 'function') hideSearch();
    fbLastFocus = document.activeElement;
    fbCtxSet(opts.course || '');
    fbTabSet(opts.tab || 'bug');
    fb.hidden = false;
    document.documentElement.classList.add('fb-open');
    window.setTimeout(function () { if (fbBox) fbBox.focus(); }, 30);
  }
  function closeFb() {
    if (!fb || fb.hidden) return;
    fb.hidden = true;
    document.documentElement.classList.remove('fb-open');
    if (fbLastFocus && fbLastFocus.focus) { try { fbLastFocus.focus(); } catch (e) { /* ignore */ } }
  }
  function fbFocusables() {
    var sel = 'button, [href], input, select, textarea, iframe, [tabindex]:not([tabindex="-1"])';
    return Array.prototype.filter.call(fb.querySelectorAll(sel), function (el) {
      return !el.disabled && !el.hidden && el.offsetParent !== null && !el.closest('[hidden]');
    });
  }

  if (fb) {
    // 内置预览窗口等沙箱环境：一开始就不显示嵌入区，直接给「新窗口打开」按钮
    if (fbOpaque) fbShowGo('preview');
    // 兜底联系方式
    [['fbQQ', FB_QQ], ['fbEmail', FB_EMAIL]].forEach(function (p) {
      var el = document.getElementById(p[0]);
      if (el) el.textContent = p[1];
    });

    // 弹层内点击：遮罩 / 关闭按钮 / 页签
    fb.addEventListener('click', function (e) {
      if (e.target.closest('[data-fb-close]')) { closeFb(); return; }
      var tb = e.target.closest('[data-fb-tab-btn]');
      if (tb) { fbTabSet(tb.getAttribute('data-fb-tab-btn')); return; }
    });
    fb.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); closeFb(); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        var curTab = e.target.closest ? e.target.closest('[data-fb-tab-btn]') : null;
        if (curTab) {
          e.preventDefault();
          var nt = fbTab === 'share' ? 'bug' : 'share';
          fbTabSet(nt);
          var nb = fb.querySelector('[data-fb-tab-btn="' + nt + '"]');
          if (nb) nb.focus();
          return;
        }
      }
      if (e.key === 'Tab') {
        var f = fbFocusables();
        if (!f.length) return;
        var first = f[0], last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === fbBox)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    // 弹层开着时把窗口拉宽到能嵌入，补加载当前页签的问卷；变窄则自动切回「新窗口打开」卡片（CSS 处理）
    function fbOnWideChange() { if (!fb.hidden) fbFrame(fbTab); }
    if (fbWide.addEventListener) fbWide.addEventListener('change', fbOnWideChange);
    else if (fbWide.addListener) fbWide.addListener(fbOnWideChange);
  }

  // 全站入口：悬浮按钮、首页提示条、科目页「有误？反馈」、页脚
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-fb-open]') : null;
    if (!t) return;
    e.preventDefault();
    openFb({ tab: t.getAttribute('data-fb-tab') || 'bug', course: t.getAttribute('data-fb-course') || '' });
  });

  /* ---------------- 路由 ---------------- */
  function route() {
    var m = location.hash.match(/^#\/course\/([\w-]+)/);
    if (m) {
      var c = null;
      data.courses.forEach(function (x) { if (x.id === m[1]) c = x; });
      if (c) {
        renderCourse(c.id);
        announce('已打开' + c.name);
        return;
      }
      // 不存在的科目：把地址栏 hash 纠正回首页，不停留在错误链接上
      try { history.replaceState(null, '', location.pathname + location.search + '#/'); }
      catch (e) { location.replace('#/'); return; }
      renderHome();
      return;
    }
    if (location.hash && location.hash !== '#/' && location.hash !== '#') {
      try { history.replaceState(null, '', location.pathname + location.search + '#/'); }
      catch (e) { location.replace('#/'); return; }
    }
    renderHome();
  }
  window.addEventListener('hashchange', route);
  route();
})();
