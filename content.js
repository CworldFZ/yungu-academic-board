/* 云谷学业看板 · content script
 *
 * 在 task.yungu.org 上读取你自己的学业数据（与页面「学业进展 / studentCourse」同源的接口），
 * 在浏览器本地汇总成：每科创面雷达图 + 分项得分 + 与年级平均的差距 + 逐项明细。
 *
 * 纯本地：不发送任何数据到第三方；只用同源 fetch（浏览器已有的登录态）。
 */
(function () {
  'use strict';

  if (window.__YG_BOARD_MOUNTED__) return;
  window.__YG_BOARD_MOUNTED__ = true;

  var VERSION = '1.0.0';

  /* ------------------------------ 小工具 ------------------------------ */

  var ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; });
  }
  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function fixed(v, d) {
    var n = num(v);
    return n == null ? '—' : n.toFixed(d == null ? 2 : d);
  }
  function nice(v) {
    var n = num(v);
    if (n == null) return '—';
    return Math.abs(n % 1) < 1e-9 ? String(n) : String(Math.round(n * 100) / 100);
  }
  function signed(v, d) {
    if (v == null || !Number.isFinite(v)) return '—';
    var n = v.toFixed(d == null ? 2 : d);
    return v > 0 ? '+' + n : v < 0 ? n : '±0' + (d == null || d === 0 ? '' : '.' + '0'.repeat(d));
  }
  function round2(v) {
    var n = num(v);
    return n == null ? null : Math.round(n * 100) / 100;
  }
  function weightText(w) {
    var n = num(w);
    if (n == null) return '—';
    var v = Math.round(n * 1000) / 10;
    return (Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v) + '%';
  }
  function parseWeight(w) {
    if (w === null || w === undefined || w === '') return null;
    if (typeof w === 'number') return w;
    var m = String(w).match(/([\d.]+)\s*%/);
    if (m) return parseFloat(m[1]) / 100;
    var n = Number(w);
    return Number.isFinite(n) ? n : null;
  }
  function parseLevel(lv) {
    if (!lv) return { text: '', name: '', no: null };
    var m = String(lv).match(/^(.*?)\s*\[(\d+)\]\s*$/);
    if (m) return { text: String(lv).trim(), name: m[1].trim(), no: Number(m[2]) };
    return { text: String(lv).trim(), name: String(lv).trim(), no: null };
  }

  /* ------------------------------ 网络 ------------------------------ */

  function toQuery(params) {
    var sp = new URLSearchParams();
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v !== undefined && v !== null) sp.set(k, String(v));
    });
    return sp.toString();
  }

  function apiGet(path, params) {
    var url = path + (params ? '?' + toQuery(params) : '');
    return fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' · ' + path);
      return res.text();
    }).then(function (txt) {
      var data;
      try { data = JSON.parse(txt); } catch (e) { throw new Error('接口返回的不是 JSON · ' + path); }
      if (data && data.ifLogin === false) {
        var err = new Error('登录状态已失效');
        err.notLogin = true;
        throw err;
      }
      if (data && data.status === false) {
        throw new Error((data.message || '接口返回失败') + ' · ' + path);
      }
      return data;
    });
  }

  function pool(items, limit, worker) {
    var out = new Array(items.length);
    var idx = 0;
    function run() {
      if (idx >= items.length) return Promise.resolve();
      var i = idx++;
      return Promise.resolve().then(function () { return worker(items[i], i); }).then(function (v) {
        out[i] = v;
        return run();
      });
    }
    var runners = [];
    for (var k = 0; k < Math.min(limit, items.length); k++) runners.push(run());
    return Promise.all(runners).then(function () { return out; });
  }

  /* ------------------------------ 读取 ------------------------------ */

  function loadBoard(onProgress) {
    return apiGet('/api/currentUser').then(function (meRes) {
      var me = meRes.content || {};
      if (!me.userId) throw new Error('无法识别当前用户（/api/currentUser 没有 userId）');
      return apiGet('/api/homeSchool/currentSemesterId').then(function (semRes) {
        var semesterId = semRes.content;
        return apiGet('/api/listCourseAndScoreBySemId', { studentUserId: me.userId, semesterId: semesterId }).then(function (listRes) {
          var list = Array.isArray(listRes.content) ? listRes.content : [];
          return apiGet('/api/listLearningOverview', { semesterId: semesterId, identityType: 2, studentUserId: me.userId })
            .then(function (ovRes) { return Array.isArray(ovRes.content) ? ovRes.content : []; })
            .catch(function () { return []; })
            .then(function (overview) {
              var ovMap = {};
              overview.forEach(function (o) { if (o && o.courseId != null) ovMap[o.courseId] = o; });
              var done = 0;
              if (onProgress) onProgress(0, list.length);
              return pool(list, 4, function (c) {
                var common = { studentUserId: me.userId, courseId: c.courseId, semesterId: semesterId };
                var jobs = [
                  ['perf', apiGet('/api/comprehensivePerformance', Object.assign({}, common, { ifStudentView: true }))],
                  ['info', apiGet('/api/studentInfoAndCourseScore', Object.assign({}, common, { ifStudentView: true }))],
                  ['eval', apiGet('/api/listEvaluationScoreByStuId', Object.assign({}, common, { status: 1, ifStudentView: true }))]
                ];
                return Promise.all(jobs.map(function (j) {
                  return j[1].catch(function (e) { return { __error: e }; });
                })).then(function (settled) {
                  var out = { courseId: c.courseId, name: c.courseName || ('课程 ' + c.courseId) };
                  jobs.forEach(function (j, i) {
                    var r = settled[i];
                    if (r && r.__error) out.errors = (out.errors || []).concat([{ part: j[0], message: r.__error.message || String(r.__error) }]);
                    else out[j[0]] = r;
                  });
                  done += 1;
                  if (onProgress) onProgress(done, list.length);
                  return out;
                });
              }).then(function (rawCourses) {
                if (onProgress) onProgress(list.length, list.length);
                return { me: me, semesterId: semesterId, courses: rawCourses.map(function (rc) { return analyzeCourse(rc, ovMap[rc.courseId] || null); }) };
              });
            });
        });
      });
    });
  }

  /* ------------------------------ 分析 ------------------------------ */

  function toDim(cat) {
    var score = num(cat.score);
    var total = num(cat.totalScore) || 100;
    var pct = (score != null && total > 0) ? score / total * 100 : null;
    var avgRaw = num(cat.gradeAverage);
    var avg = (avgRaw != null && avgRaw > 0) ? avgRaw : null;
    var w = parseWeight(cat.weights);
    var lv = parseLevel(cat.levelName);
    var mx = num(cat.maxScore), mn = num(cat.minScore);
    var children = Array.isArray(cat.childrenList) ? cat.childrenList.map(toDim) : [];
    return {
      name: cat.categoryName || cat.categoryEnName || '未命名',
      score: score, total: total, pct: pct,
      avg: avg, weight: w,
      max: mx, min: mn,
      levelText: lv.text, levelNo: lv.no,
      graded: score != null && pct != null,
      children: children
    };
  }

  function analyzeCourse(rc, ov) {
    var perf = (rc.perf && rc.perf.content) || {};
    var cats = Array.isArray(perf.categoryList) ? perf.categoryList : [];
    var dims = cats.map(toDim);
    var graded = dims.filter(function (d) { return d.graded; });
    var gradedWeight = graded.reduce(function (s, d) { return s + (d.weight || 0); }, 0);
    var score = num(perf.score);
    var totalScore = num(perf.totalScore) || 100;
    var lv = parseLevel(perf.courseScore);
    var unscored = dims.filter(function (d) { return !d.graded; });
    var unscoredWeight = unscored.reduce(function (s, d) { return s + (d.weight || 0); }, 0);

    var gaps = graded.filter(function (d) { return d.avg != null; }).map(function (d) {
      return { dim: d.name, gap: d.pct - d.avg };
    });

    var lost = graded.map(function (d) {
      var share = gradedWeight > 0 ? (d.weight || 0) / gradedWeight : 0;
      return { dim: d.name, lost: (100 - d.pct) * share, weight: d.weight };
    }).sort(function (a, b) { return b.lost - a.lost; });

    var info = (rc.info && rc.info.content) || {};
    var ov2 = ov || {};

    var evalCats = (rc.eval && Array.isArray(rc.eval.content)) ? rc.eval.content : [];
    var evals = evalCats.map(function (ec) {
      var items = Array.isArray(ec.evaluationItemList) ? ec.evaluationItemList.map(function (it) {
        var sc = num(it.score), tt = num(it.totalScore);
        return {
          name: it.evaluationItemName || it.evaluationItemEnName || '未命名',
          score: sc, total: tt, pct: sc != null && tt ? sc / tt * 100 : null,
          levelText: parseLevel(it.levelName).text, comment: it.content || ''
        };
      }) : [];
      return { name: ec.categoryName || ec.categoryEnName || '未命名', items: items };
    }).filter(function (ec) { return ec.items.length > 0; });

    return {
      id: rc.courseId, name: rc.name,
      levelText: lv.text || perf.courseScore || '', levelName: lv.name, levelNo: lv.no,
      score: score, totalScore: totalScore,
      dims: dims, graded: graded, gradedWeight: gradedWeight,
      unscored: unscored, unscoredWeight: unscoredWeight,
      gaps: gaps, lost: lost,
      info: info, ov: ov2, evals: evals,
      errors: rc.errors || []
    };
  }

  function summarize(data) {
    var all = data.courses;
    var withScore = all.filter(function (c) { return c.score != null; });
    var avgScore = withScore.length ? withScore.reduce(function (s, c) { return s + c.score; }, 0) / withScore.length : null;
    var maxC = null, minC = null;
    withScore.forEach(function (c) {
      if (!maxC || c.score > maxC.score) maxC = c;
      if (!minC || c.score < minC.score) minC = c;
    });
    var levelCount = {};
    all.forEach(function (c) {
      var k = c.levelNo == null ? 0 : c.levelNo;
      levelCount[k] = (levelCount[k] || 0) + 1;
    });
    var gradedCount = 0, dimCount = 0;
    all.forEach(function (c) { gradedCount += c.graded.length; dimCount += c.dims.length; });
    var ranks = all.map(function (c) {
      var g = c.ov && c.ov.gradeRank ? String(c.ov.gradeRank) : '';
      return num(g.replace('%', ''));
    }).filter(function (v) { return v != null; });
    var avgRank = ranks.length ? ranks.reduce(function (s, v) { return s + v; }, 0) / ranks.length : null;
    var gapRows = [], lostRows = [];
    all.forEach(function (c) {
      c.gaps.forEach(function (g) { gapRows.push({ courseName: c.name, dim: g.dim, gap: g.gap }); });
      c.lost.forEach(function (l) { if (l.lost != null) lostRows.push({ courseName: c.name, dim: l.dim, lost: l.lost }); });
    });
    gapRows.sort(function (a, b) { return b.gap - a.gap; });
    lostRows.sort(function (a, b) { return b.lost - a.lost; });
    return { avgScore: avgScore, levelCount: levelCount, gradedCount: gradedCount, dimCount: dimCount, avgRank: avgRank, gapRows: gapRows, lostRows: lostRows, maxCourse: maxC, minCourse: minC };
  }

  /* ------------------------------ 状态 ------------------------------ */

  var state = {
    loading: false,
    error: null,
    data: null,
    loadedAt: null,
    progress: { done: 0, total: 0 }
  };

  /* ------------------------------ 样式 ------------------------------ */

  var CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    .root { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #0f172a; font-size: 13px; line-height: 1.5; }
    button { font: inherit; }
    .fab { position: fixed; right: 22px; bottom: 22px; pointer-events: auto; display: inline-flex; align-items: center; gap: 8px; padding: 11px 16px; border: 0; border-radius: 999px; background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #fff; font-size: 13px; font-weight: 600; letter-spacing: .2px; cursor: pointer; box-shadow: 0 8px 24px rgba(37, 99, 235, .35); transition: transform .15s ease, box-shadow .15s ease; user-select: none; }
    .fab:hover { transform: translateY(-1px); box-shadow: 0 12px 28px rgba(37, 99, 235, .42); }
    .root.board-open .fab { display: none; }
    .fab-ico { font-size: 15px; line-height: 1; }
    .backdrop { position: fixed; inset: 0; pointer-events: auto; background: rgba(15, 23, 42, .52); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px); display: flex; align-items: center; justify-content: center; padding: 2vh 2vw; }
    .backdrop[hidden] { display: none; }
    .panel { width: min(1240px, 96vw); height: min(94vh, 1040px); background: #f8fafc; border-radius: 16px; box-shadow: 0 24px 70px rgba(15, 23, 42, .38); display: flex; flex-direction: column; overflow: hidden; }
    .panel-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; background: #fff; border-bottom: 1px solid #e2e8f0; }
    .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .brand-logo { width: 34px; height: 34px; border-radius: 9px; background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 17px; flex: 0 0 auto; }
    .brand h1 { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.3; }
    .brand .sub { margin: 1px 0 0; font-size: 11.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 56vw; }
    .actions { display: flex; gap: 8px; flex: 0 0 auto; }
    .btn { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 8px; padding: 6px 11px; font-size: 12px; cursor: pointer; }
    .btn:hover { background: #f1f5f9; }
    .btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
    .btn.primary:hover { background: #1d4ed8; }
    .btn.icon { padding: 6px 9px; font-size: 14px; line-height: 1; }
    .panel-body { flex: 1 1 auto; overflow-y: auto; padding: 16px 20px 26px; }
    .panel-foot { flex: 0 0 auto; padding: 8px 20px; font-size: 11px; color: #94a3b8; background: #fff; border-top: 1px solid #e2e8f0; }
    .loading { display: flex; gap: 12px; align-items: center; padding: 40px 10px; justify-content: center; color: #475569; }
    .spinner { width: 22px; height: 22px; border-radius: 50%; border: 2.5px solid #dbeafe; border-top-color: #2563eb; animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .muted { color: #94a3b8; }
    .error-box { margin: 30px auto; max-width: 560px; background: #fff; border: 1px solid #fecaca; border-radius: 12px; padding: 18px 20px; }
    .error-box h2 { margin: 0 0 6px; font-size: 15px; color: #b91c1c; }
    .error-box p { margin: 4px 0; color: #475569; font-size: 12.5px; }
    .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
    .stat { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 12px 14px; min-width: 0; }
    .stat label { display: block; font-size: 11.5px; color: #64748b; }
    .stat .big { font-size: 21px; font-weight: 700; line-height: 1.35; margin-top: 2px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .stat .big small { font-size: 12px; font-weight: 500; color: #64748b; }
    .stat .sm { font-size: 11.5px; color: #94a3b8; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .gaps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }
    .gap-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 12px 14px; }
    .gap-card h3 { margin: 0 0 6px; font-size: 12.5px; font-weight: 700; display: flex; gap: 6px; align-items: center; }
    .gap-card.up h3 { color: #047857; }
    .gap-card.down h3 { color: #b91c1c; }
    .gap-card.lost h3 { color: #b45309; }
    .orow { display: flex; align-items: baseline; gap: 6px; padding: 4px 0; border-bottom: 1px dashed #f1f5f9; font-size: 12px; }
    .orow:last-child { border-bottom: 0; }
    .ocourse { color: #64748b; flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 34%; }
    .odim { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #334155; }
    .oval { flex: 0 0 auto; font-weight: 700; font-variant-numeric: tabular-nums; }
    .up { color: #059669; }
    .down { color: #dc2626; }
    .flat { color: #64748b; }
    .empty-row { font-size: 12px; color: #94a3b8; padding: 4px 0; }
    .sec-title { margin: 20px 2px 2px; font-size: 13px; font-weight: 700; color: #334155; }
    .course { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px 18px 14px; margin-top: 12px; }
    .c-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
    .c-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
    .c-title h2 { margin: 0; font-size: 15px; font-weight: 700; }
    .c-score { white-space: nowrap; }
    .c-score b { font-size: 22px; font-weight: 700; }
    .c-score span { font-size: 12px; color: #94a3b8; margin-left: 3px; }
    .badge { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; }
    .lv5 { background: #ede9fe; color: #6d28d9; }
    .lv4 { background: #e0f2fe; color: #0369a1; }
    .lv3 { background: #dcfce7; color: #15803d; }
    .lv2 { background: #fef3c7; color: #b45309; }
    .lv1 { background: #fee2e2; color: #b91c1c; }
    .lv0 { background: #f1f5f9; color: #475569; }
    .tag { font-size: 11px; color: #475569; background: #f1f5f9; padding: 2px 8px; border-radius: 999px; }
    .c-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
    .chip { font-size: 11px; color: #475569; background: #f8fafc; border: 1px solid #e2e8f0; padding: 2px 8px; border-radius: 999px; }
    .chip b { font-weight: 600; color: #0f172a; }
    .chip.warn { border-color: #fde68a; background: #fffbeb; color: #92400e; }
    .chip.warn b { color: #92400e; }
    .c-grid { display: grid; grid-template-columns: minmax(0, 360px) minmax(0, 1fr); gap: 18px; margin-top: 10px; align-items: start; }
    .chart-wrap { border: 1px solid #f1f5f9; border-radius: 10px; padding: 6px 6px 2px; background: #fcfdff; }
    .radar { display: block; width: 100%; height: auto; }
    .chart-note { font-size: 12px; color: #94a3b8; padding: 24px 10px; text-align: center; border: 1px dashed #e2e8f0; border-radius: 10px; }
    .legend { display: flex; justify-content: center; gap: 16px; font-size: 11px; color: #64748b; padding: 2px 0 6px; }
    .legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
    .dot.mine { background: rgba(37, 99, 235, .35); border: 1.5px solid #2563eb; }
    .dot.avg { background: rgba(16, 185, 129, .25); border: 1.5px dashed #10b981; }
    .dim-table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .dim-table th { text-align: left; font-weight: 500; color: #64748b; font-size: 11px; padding: 5px 6px; border-bottom: 1px solid #e2e8f0; white-space: nowrap; }
    .dim-table td { padding: 5px 6px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
    .dim-table .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .dim-table .of { color: #94a3b8; font-size: 10.5px; }
    .dim-table tr.ungraded td { color: #94a3b8; }
    .dim-table tr.sub td { color: #64748b; font-size: 11px; }
    .dim-table tr.sub td:first-child { padding-left: 16px; }
    .c-foot { margin-top: 8px; font-size: 11.5px; color: #64748b; }
    .c-foot .warn { color: #92400e; }
    .c-err { margin-top: 8px; font-size: 11.5px; color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 6px 10px; }
    .evwrap { margin-top: 10px; border-top: 1px solid #f1f5f9; padding-top: 8px; }
    .evwrap summary { cursor: pointer; color: #2563eb; font-size: 12px; font-weight: 600; user-select: none; }
    .evlist { margin-top: 8px; border: 1px solid #f1f5f9; border-radius: 10px; padding: 6px 10px; background: #fcfdff; }
    .evcat + .evcat { margin-top: 8px; }
    .evcat-h { font-size: 11.5px; font-weight: 700; color: #334155; margin: 4px 0 2px; }
    .evitem { padding: 4px 0; border-bottom: 1px solid #f8fafc; }
    .evline { display: flex; gap: 8px; align-items: baseline; justify-content: space-between; font-size: 12px; }
    .evname { overflow-wrap: anywhere; }
    .evscore { white-space: nowrap; color: #0f172a; font-weight: 600; font-variant-numeric: tabular-nums; }
    .evcmt { margin-top: 2px; font-size: 11.5px; color: #64748b; }
    @media (max-width: 860px) {
      .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .gaps { grid-template-columns: 1fr; }
      .c-grid { grid-template-columns: 1fr; }
    }
  `;

  /* ------------------------------ 组件（HTML 字符串） ------------------------------ */

  function levelBadge(text, no, extraClass) {
    if (!text) return '';
    var cls = (no != null && no >= 1 && no <= 5) ? 'lv' + no : 'lv0';
    return '<span class="badge ' + cls + (extraClass ? ' ' + extraClass : '') + '">' + esc(text) + '</span>';
  }

  function radarSVG(dims) {
    var items = dims.filter(function (d) { return d.graded && d.pct != null; }).slice(0, 8);
    var n = items.length;
    if (n < 3) return '<div class="chart-note">已出分的维度不足 3 个，画不出雷达图——看右边的表格。</div>';

    var W = 400, H = 300, cx = 200, cy = 152, R = 88;
    function ang(i) { return -Math.PI / 2 + i * 2 * Math.PI / n; }
    function P(i, v) {
      var a = ang(i);
      var r = Math.max(0, Math.min(100, v)) / 100 * R;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    }
    function poly(vals) {
      return vals.map(function (v, i) { return P(i, v)[0].toFixed(1) + ',' + P(i, v)[1].toFixed(1); }).join(' ');
    }

    var p = [];
    p.push('<svg class="radar" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img">');
    [25, 50, 75, 100].forEach(function (r) {
      p.push('<polygon points="' + poly(items.map(function () { return r; })) + '" fill="' + (r === 100 ? 'rgba(241,245,249,.55)' : 'none') + '" stroke="#e2e8f0" stroke-width="1"/>');
    });
    items.forEach(function (_, i) {
      var q = P(i, 100);
      p.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + q[0].toFixed(1) + '" y2="' + q[1].toFixed(1) + '" stroke="#e2e8f0" stroke-width="1"/>');
    });
    var avgVals = items.map(function (d) { return d.avg; });
    if (avgVals.every(function (v) { return v != null; })) {
      p.push('<polygon points="' + poly(avgVals) + '" fill="rgba(16,185,129,.10)" stroke="#10b981" stroke-width="1.5" stroke-dasharray="4 3"/>');
    }
    p.push('<polygon points="' + poly(items.map(function (d) { return d.pct; })) + '" fill="rgba(37,99,235,.16)" stroke="#2563eb" stroke-width="2"/>');
    items.forEach(function (d, i) {
      var a = ang(i), c = Math.cos(a), s = Math.sin(a);
      var lx = cx + c * (R + 15), ly = cy + s * (R + 15) + 3.5;
      var anchor = Math.abs(c) < 0.25 ? 'middle' : (c > 0 ? 'start' : 'end');
      var maxLen = Math.abs(c) > 0.7 ? 6 : 10;
      var shortName = d.name.length > maxLen ? d.name.slice(0, maxLen) + '…' : d.name;
      p.push('<text x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="' + anchor + '" font-size="10.5" fill="#475569"><title>' + esc(d.name) + '</title>' + esc(shortName) + '</text>');
      var pt = P(i, d.pct);
      p.push('<circle cx="' + pt[0].toFixed(1) + '" cy="' + pt[1].toFixed(1) + '" r="2.6" fill="#2563eb"/>');
    });
    p.push('</svg>');
    return '<div class="chart-wrap">' + p.join('') + '<div class="legend"><span><i class="dot mine"></i>我的得分</span><span><i class="dot avg"></i>年级平均</span></div></div>';
  }

  function dimTableHtml(c) {
    var rows = [];
    rows.push('<div style="overflow-x:auto"><table class="dim-table"><thead><tr>'
      + '<th>维度</th><th class="num">得分</th><th class="num">权重</th><th>档位</th><th class="num">年级平均</th><th class="num">差距</th>'
      + '</tr></thead><tbody>');

    c.dims.forEach(function (d) {
      var rowClass = d.graded ? '' : ' class="ungraded"';
      var scoreCell = d.graded ? fixed(d.score, 2) + '<span class="of">/' + esc(d.total) + '</span>' : '未出分';
      var lv = d.levelText ? levelBadge(d.levelText, d.levelNo) : '<span class="muted">—</span>';
      var gapCell = '<span class="muted">—</span>';
      if (d.graded && d.avg != null) {
        var g = d.pct - d.avg;
        gapCell = '<span class="' + (g > 0 ? 'up' : g < 0 ? 'down' : 'flat') + '">' + signed(g) + '</span>';
      }
      rows.push('<tr' + rowClass + '>'
        + '<td>' + esc(d.name) + '</td>'
        + '<td class="num">' + scoreCell + '</td>'
        + '<td class="num">' + weightText(d.weight) + '</td>'
        + '<td>' + lv + '</td>'
        + '<td class="num">' + (d.avg != null ? fixed(d.avg, 2) + (d.graded ? '' : '*') : '<span class="muted">—</span>') + '</td>'
        + '<td class="num">' + gapCell + '</td>'
        + '</tr>');
      if (d.children && d.children.length) {
        d.children.forEach(function (ch) {
          if (!ch.graded) return;
          rows.push('<tr class="sub">'
            + '<td>↳ ' + esc(ch.name) + '</td>'
            + '<td class="num">' + fixed(ch.score, 2) + '<span class="of">/' + esc(ch.total) + '</span></td>'
            + '<td class="num">' + weightText(ch.weight) + '</td>'
            + '<td>' + (ch.levelText ? esc(ch.levelText) : '—') + '</td>'
            + '<td class="num">' + (ch.avg != null ? fixed(ch.avg, 2) : '—') + '</td>'
            + '<td class="num">' + (ch.graded && ch.avg != null ? '<span class="' + (ch.pct - ch.avg > 0 ? 'up' : 'down') + '">' + signed(ch.pct - ch.avg) + '</span>' : '—') + '</td>'
            + '</tr>');
        });
      }
    });
    rows.push('</tbody></table></div>');
    if (c.dims.some(function (d) { return !d.graded && d.avg != null; })) {
      rows.push('<div class="muted" style="font-size:11px;margin-top:4px">* 该维度还没出你的分，年级平均已有</div>');
    }
    return rows.join('');
  }

  function chip(label, val, cls) {
    if (val === null || val === undefined || val === '') return '';
    return '<span class="chip' + (cls ? ' ' + cls : '') + '">' + esc(label) + (val !== '' ? ' <b>' + esc(val) + '</b>' : '') + '</span>';
  }

  function itemsHtml(c) {
    if (!c.evals.length) return '';
    var total = c.evals.reduce(function (s, ec) { return s + ec.items.length; }, 0);
    var catBlocks = c.evals.map(function (ec) {
      var items = ec.items.map(function (it) {
        var sp;
        if (it.score != null && it.total != null) sp = nice(it.score) + ' / ' + nice(it.total);
        else if (it.levelText) sp = it.levelText;
        else sp = '未评分';
        return '<div class="evitem">'
          + '<div class="evline"><span class="evname">' + esc(it.name) + '</span><span class="evscore">' + esc(sp) + '</span></div>'
          + (it.comment ? '<div class="evcmt">' + esc(it.comment) + '</div>' : '')
          + '</div>';
      }).join('');
      return '<div class="evcat"><div class="evcat-h">' + esc(ec.name) + '</div>' + items + '</div>';
    }).join('');
    return '<details class="evwrap"><summary>逐项明细 · ' + total + ' 项作业 / 任务（含教师评语）</summary><div class="evlist">' + catBlocks + '</div></details>';
  }

  function courseCardHtml(c) {
    var info = c.info || {};
    var chips = [
      chip('出勤', info.attendanceRate),
      chip('任务提交', info.taskSubmissionRate),
      chip('按时提交', info.punctualitySubmissionRate),
      chip('教师确认', info.teacherConfirmRate),
      chip('逾期', info.overdueTaskCount != null && info.overdueTaskCount !== 0 ? String(info.overdueTaskCount) : '', 'warn'),
      chip('未交', info.unpaidTaskCount != null && info.unpaidTaskCount !== 0 ? String(info.unpaidTaskCount) : '', 'warn'),
      chip('重做', info.redoTaskCount != null && info.redoTaskCount !== 0 ? String(info.redoTaskCount) : '', 'warn')
    ].join('');

    var head = '<div class="c-head">'
      + '<div class="c-title"><h2>' + esc(c.name) + '</h2>'
      + (c.levelText ? levelBadge(c.levelText, c.levelNo) : '')
      + (c.ov && c.ov.difficultyFactor ? '<span class="tag">难度 ' + esc(c.ov.difficultyFactor) + '</span>' : '')
      + (c.ov && c.ov.gradeRank ? '<span class="tag">超越 ' + esc(c.ov.gradeRank) + ' 同年级</span>' : '')
      + '</div>'
      + '<div class="c-score">' + (c.score != null ? '<b>' + fixed(c.score) + '</b><span>/ ' + esc(c.totalScore) + '</span>' : '<span class="muted">暂无折算分</span>') + '</div>'
      + '</div>';

    var unscoredLine;
    if (c.unscored.length) {
      var names = c.unscored.map(function (d) { return esc(d.name) + ' ' + weightText(d.weight); }).join('、');
      unscoredLine = '<span class="warn">未出分：' + names + '（共 ' + weightText(c.unscoredWeight) + '）</span>';
    } else {
      unscoredLine = '所有维度已出分';
    }

    var errLine = c.errors.length
      ? '<div class="c-err">部分数据读取失败：' + esc(c.errors.map(function (e) { return e.part + '（' + e.message + '）'; }).join('；')) + '</div>'
      : '';

    return '<section class="course">'
      + head
      + (chips ? '<div class="c-chips">' + chips + '</div>' : '')
      + '<div class="c-grid"><div>' + radarSVG(c.graded) + '</div><div>' + dimTableHtml(c) + '</div></div>'
      + '<div class="c-foot">' + unscoredLine + '</div>'
      + errLine
      + itemsHtml(c)
      + '</section>';
  }

  function outlierBlock(kind, title, rows, fmt) {
    var cls = kind;
    var html = '<div class="gap-card ' + cls + '"><h3>' + esc(title) + '</h3>';
    if (!rows.length) html += '<div class="empty-row">暂无</div>';
    rows.forEach(function (r) {
      html += '<div class="orow"><span class="ocourse">' + esc(r.courseName) + '</span>'
        + '<span class="odim">' + esc(r.dim) + '</span>'
        + '<span class="oval ' + (kind === 'up' ? 'up' : kind === 'down' ? 'down' : 'down') + '">' + fmt(r) + '</span></div>';
    });
    html += '</div>';
    return html;
  }

  function statsHtml(data, sum) {
    var keys = Object.keys(sum.levelCount).sort(function (a, b) { return Number(b) - Number(a); });
    var badgeLine = keys.map(function (k) {
      var n = sum.levelCount[k];
      var no = Number(k);
      return levelBadge(no ? ('L' + no + ' ×' + n) : ('未评 ×' + n), no || null);
    }).join(' ');
    var avgRankText = sum.avgRank != null ? ('≈ ' + (Math.round(sum.avgRank * 10) / 10) + '%') : '—';
    var avgScoreText = sum.avgScore != null ? fixed(sum.avgScore, 2) : '—';
    var rangeText = (sum.maxCourse && sum.minCourse)
      ? ('最高 ' + fixed(sum.maxCourse.score, 2) + '（' + esc(sum.maxCourse.name) + '）· 最低 ' + fixed(sum.minCourse.score, 2) + '（' + esc(sum.minCourse.name) + '）')
      : '';
    return '<div class="stats">'
      + '<div class="stat"><label>平均折算分</label><div class="big">' + avgScoreText + '<small>/ 100</small></div><div class="sm" title="' + esc(rangeText) + '">' + esc(rangeText) + '</div></div>'
      + '<div class="stat"><label>等级分布</label><div class="big" style="font-size:13px;gap:4px">' + badgeLine + '</div><div class="sm">共 ' + data.courses.length + ' 门课</div></div>'
      + '<div class="stat"><label>已出分维度</label><div class="big">' + sum.gradedCount + '<small>/ ' + sum.dimCount + '</small></div><div class="sm">' + (sum.dimCount ? Math.round(sum.gradedCount / sum.dimCount * 100) + '% 已出分' : '') + '</div></div>'
      + '<div class="stat"><label>超越同年级（均值）</label><div class="big">' + avgRankText + '</div><div class="sm">来自「学情总览」的 gradeRank</div></div>'
      + '</div>';
  }

  function outliersHtml(sum) {
    var pos = sum.gapRows.filter(function (g) { return g.gap > 0.5; }).slice(0, 5);
    var neg = sum.gapRows.filter(function (g) { return g.gap < -0.5; }).slice().sort(function (a, b) { return a.gap - b.gap; }).slice(0, 5);
    var lost = sum.lostRows.filter(function (l) { return l.lost > 0.1; }).slice(0, 5);
    return '<div class="gaps">'
      + outlierBlock('up', '亮点 · 高于年级平均', pos, function (r) { return signed(r.gap); })
      + outlierBlock('down', '拖分点 · 低于年级平均', neg, function (r) { return signed(r.gap); })
      + outlierBlock('lost', '丢分最多 · 折算扣分', lost, function (r) { return '−' + fixed(r.lost, 2); })
      + '</div>';
  }

  function renderContent() {
    var data = state.data;
    var sum = summarize(data);
    var parts = [];
    parts.push(statsHtml(data, sum));
    parts.push(outliersHtml(sum));
    parts.push('<div class="sec-title">各门课程</div>');
    data.courses.forEach(function (c) { parts.push(courseCardHtml(c)); });
    return parts.join('');
  }

  /* ------------------------------ 导出 ------------------------------ */

  function csvEscape(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildExportObject() {
    var d = state.data;
    if (!d) return null;
    var sum = summarize(d);
    return {
      tool: '云谷学业看板 v' + VERSION,
      exportedAt: new Date().toISOString(),
      user: { userId: d.me.userId, name: d.me.name, grade: d.me.grade, studentNo: d.me.studentNo },
      semesterId: d.semesterId,
      courses: d.courses.map(function (c) {
        return {
          courseId: c.id, courseName: c.name,
          level: c.levelText, levelNumber: c.levelNo,
          score: c.score, totalScore: c.totalScore,
          difficulty: (c.ov && c.ov.difficultyFactor) || null,
          gradeRank: (c.ov && c.ov.gradeRank) || null,
          process: c.info,
          unscoredWeight: c.unscoredWeight,
          unscoredDimensions: c.unscored.map(function (x) { return { name: x.name, weight: x.weight }; }),
          dimensions: c.dims.map(function (x) {
            return { name: x.name, score: x.score, totalScore: x.total, weight: x.weight, weightText: weightText(x.weight), level: x.levelText, gradeAverage: x.avg, maxScore: x.max, minScore: x.min, graded: x.graded };
          }),
          gapsVsGradeAverage: c.gaps.map(function (g) { return { dimension: g.dim, gap: round2(g.gap) }; }),
          lostPointsShare: c.lost.map(function (l) { return { dimension: l.dim, lost: round2(l.lost) }; }),
          evaluationItems: c.evals
        };
      }),
      summary: {
        averageScore: round2(sum.avgScore),
        levelCount: sum.levelCount,
        gradedDimensions: sum.gradedCount,
        totalDimensions: sum.dimCount,
        averageGradeRank: round2(sum.avgRank),
        topOutliers: sum.gapRows.slice(0, 10).map(function (g) { return { course: g.courseName, dimension: g.dim, gap: round2(g.gap) }; }),
        bottomOutliers: sum.gapRows.slice(-10).reverse().map(function (g) { return { course: g.courseName, dimension: g.dim, gap: round2(g.gap) }; }),
        lostPoints: sum.lostRows.slice(0, 10).map(function (l) { return { course: l.courseName, dimension: l.dim, lost: round2(l.lost) }; })
      }
    };
  }

  function buildCsv() {
    var d = state.data;
    if (!d) return '';
    var lines = [];
    lines.push(['课程', '课程等级', '课程折算分', '维度', '维度得分', '满分', '权重', '维度档位', '年级平均', '与平均差', '折算扣分', '已出分'].join(','));
    d.courses.forEach(function (c) {
      var wsum = c.gradedWeight || 0;
      c.dims.forEach(function (x) {
        var gap = (x.graded && x.avg != null) ? round2(x.pct - x.avg) : '';
        var lost = (x.graded && wsum > 0 && x.weight != null) ? round2((100 - x.pct) * x.weight / wsum) : '';
        lines.push([
          c.name, c.levelText, c.score, x.name, x.score, x.total, x.weight != null ? weightText(x.weight) : '',
          x.levelText, x.avg, gap, lost, x.graded ? '是' : '否'
        ].map(csvEscape).join(','));
      });
    });
    return '\ufeff' + lines.join('\r\n');
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 3000);
  }

  function dateStamp() {
    var d = new Date();
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function exportJson() {
    var obj = buildExportObject();
    if (!obj) return;
    download('yungu-academic-board-' + obj.user.userId + '-' + dateStamp() + '.json', JSON.stringify(obj, null, 2), 'application/json');
  }
  function exportCsv() {
    var csv = buildCsv();
    if (!csv) return;
    var d = state.data;
    download('yungu-academic-board-' + d.me.userId + '-' + dateStamp() + '.csv', csv, 'text/csv;charset=utf-8');
  }

  /* ------------------------------ 挂载 ------------------------------ */

  var host = document.createElement('div');
  host.id = 'yg-board-host';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none;';
  document.documentElement.appendChild(host);
  var shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<style>' + CSS + '</style>'
    + '<div class="root">'
    +   '<button class="fab" type="button" data-act="open" title="云谷学业看板"><span class="fab-ico">◈</span><span>学业看板</span></button>'
    +   '<div class="backdrop" hidden>'
    +     '<div class="panel" role="dialog" aria-modal="true" aria-label="云谷学业看板">'
    +       '<div class="panel-head">'
    +         '<div class="brand"><div class="brand-logo">◈</div><div><h1>云谷学业看板</h1><div class="sub" id="yg-sub">还未读取</div></div></div>'
    +         '<div class="actions">'
    +           '<button class="btn" type="button" data-act="refresh">刷新</button>'
    +           '<button class="btn" type="button" data-act="json">导出 JSON</button>'
    +           '<button class="btn" type="button" data-act="csv">导出 CSV</button>'
    +           '<button class="btn icon" type="button" data-act="close" aria-label="关闭">✕</button>'
    +         '</div>'
    +       '</div>'
    +       '<div class="panel-body" id="yg-body"></div>'
    +       '<div class="panel-foot">数据来自 task.yungu.org 同源接口，只在浏览器本地整理 · 非官方工具 · v' + VERSION + '</div>'
    +     '</div>'
    +   '</div>'
    + '</div>';

  function $q(sel) { return shadow.querySelector(sel); }

  function isOpen() {
    var bd = $q('.backdrop');
    return bd && !bd.hidden;
  }

  function openBoard() {
    var bd = $q('.backdrop');
    if (!bd) return;
    bd.hidden = false;
    var root = $q('.root');
    if (root) root.classList.add('board-open');
    try { document.documentElement.style.overflow = 'hidden'; } catch (e) {}
    if (!state.data && !state.loading) refresh();
    else render();
  }

  function closeBoard() {
    var bd = $q('.backdrop');
    if (!bd) return;
    bd.hidden = true;
    var root = $q('.root');
    if (root) root.classList.remove('board-open');
    try { document.documentElement.style.overflow = ''; } catch (e) {}
  }

  function updateProgress(done, total) {
    var el = $q('#yg-progress');
    if (el) el.textContent = total ? ('正在读取课程 ' + done + ' / ' + total) : '正在获取学期信息…';
  }

  function render() {
    var body = $q('#yg-body');
    var sub = $q('#yg-sub');
    if (!body || !sub) return;

    if (state.loading) {
      sub.textContent = '读取中…';
      var pr = state.progress;
      body.innerHTML = '<div class="loading"><div class="spinner"></div><div><b>正在读取云谷课堂数据</b>'
        + '<div class="muted" id="yg-progress">' + (pr.total ? ('正在读取课程 ' + pr.done + ' / ' + pr.total) : '正在获取学期信息…') + '</div></div></div>';
      return;
    }

    if (state.error) {
      var err = state.error;
      sub.textContent = '读取失败';
      var msg = (err && err.notLogin)
        ? '<h2>登录状态已失效</h2><p>请先在 task.yungu.org 重新登录（打开 <b>#/studentCourse</b> 页面），登录后回来点「重试」。</p>'
        : '<h2>读取失败</h2><p>' + esc(err && err.message ? err.message : String(err)) + '</p><p class="muted">如果页面刚打开、登录还没完成，稍等几秒再重试。</p>';
      body.innerHTML = '<div class="error-box">' + msg + '<p style="margin-top:10px"><button class="btn primary" type="button" data-act="refresh">重试</button></p></div>';
      return;
    }

    if (!state.data) {
      sub.textContent = '还未读取';
      body.innerHTML = '<div class="loading">点「刷新」开始读取。</div>';
      return;
    }

    var d = state.data;
    var me = d.me || {};
    var who = me.identityShowName || me.name || '当前用户';
    var ts = state.loadedAt ? state.loadedAt.toLocaleTimeString('zh-CN', { hour12: false }) : '';
    sub.textContent = who + ' · G' + (me.grade != null ? me.grade : '?') + ' · 学期 ' + d.semesterId + (ts ? ' · 读取于 ' + ts : '');
    body.innerHTML = renderContent();
  }

  function refresh() {
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    state.progress = { done: 0, total: 0 };
    render();
    loadBoard(function (done, total) {
      state.progress = { done: done, total: total };
      updateProgress(done, total);
    }).then(function (data) {
      state.data = data;
      state.loadedAt = new Date();
    }).catch(function (err) {
      state.error = err;
    }).then(function () {
      state.loading = false;
      render();
    });
  }

  shadow.addEventListener('click', function (ev) {
    var bd = $q('.backdrop');
    if (ev.target === bd && bd && !bd.hidden) { closeBoard(); return; }
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'open') openBoard();
    else if (act === 'close') closeBoard();
    else if (act === 'refresh') refresh();
    else if (act === 'json') exportJson();
    else if (act === 'csv') exportCsv();
  });

  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && isOpen()) closeBoard();
  }, true);
})();
