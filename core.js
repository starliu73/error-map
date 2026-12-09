/**
 * Learning Diagnostic Engine
 * 三年错题 -> 认知诊断 -> 错误预测 -> 学习路径优化
 * 纯计算模块，浏览器与 Node 通用。
 */
(function (global) {
  'use strict';

  /* ---------- 基础工具 ---------- */
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function weightedPick(rng, weights) {
    const keys = Object.keys(weights);
    let sum = 0;
    for (const k of keys) sum += Math.max(0, weights[k]);
    let r = rng() * sum;
    for (const k of keys) {
      r -= Math.max(0, weights[k]);
      if (r <= 0) return k;
    }
    return keys[keys.length - 1];
  }

  /* ---------- 领域定义 ---------- */
  // 高中数学 10 个核心知识点，deps 表示先修依赖
  const TOPICS = [
    { id: 'func',     name: '函数与性质',     group: '函数', deps: [] },
    { id: 'deriv',    name: '导数及其应用',   group: '函数', deps: ['func'] },
    { id: 'trig',     name: '三角与解三角形', group: '三角', deps: [] },
    { id: 'seq',      name: '数列',           group: '代数', deps: [] },
    { id: 'ineq',     name: '不等式',         group: '代数', deps: [] },
    { id: 'geom',     name: '立体几何',       group: '几何', deps: ['vector'] },
    { id: 'analytic', name: '解析几何',       group: '几何', deps: ['func', 'vector'] },
    { id: 'prob',     name: '概率与统计',     group: '概率', deps: [] },
    { id: 'vector',   name: '平面向量',       group: '几何', deps: ['trig'] },
    { id: 'complex',  name: '复数',           group: '代数', deps: [] }
  ];

  // 六类思维习惯 / 错误类型
  const ERROR_TYPES = [
    { key: 'concept',    name: '概念理解',   color: '#FF4D6D', desc: '定义、定理理解不到位' },
    { key: 'fixation',   name: '思维定势',   color: '#B57BFF', desc: '套用熟悉套路，忽略条件变化' },
    { key: 'calc',       name: '计算失误',   color: '#FFB84D', desc: '运算、化简、符号错误' },
    { key: 'misread',    name: '审题偏差',   color: '#4D9DFF', desc: '漏看条件、误解题意' },
    { key: 'memory',     name: '记忆遗忘',   color: '#4DE8B0', desc: '公式、结论记混或遗忘' },
    { key: 'expression', name: '表达不规范', color: '#FF7AB8', desc: '步骤缺失、书写不规范' }
  ];

  // 知识点错误权重：刻意形成帕累托分布（前 3 个占约 83%）
  const ERROR_WEIGHT = {
    deriv: 0.35, analytic: 0.28, trig: 0.20, func: 0.08, seq: 0.05,
    geom: 0.02, prob: 0.01, ineq: 0.005, vector: 0.003, complex: 0.002
  };

  // 全局思维习惯先验：让少数习惯成为主导
  const TYPE_PRIOR = {
    concept: 1.30, fixation: 1.28, calc: 1.0,
    misread: 0.85, memory: 0.70, expression: 0.60
  };

  // 知识点 x 错误类型亲和度
  const AFFINITY = {
    func:     { concept: 1.6, fixation: 1.0, calc: 0.9, misread: 0.8, memory: 0.9, expression: 0.7 },
    deriv:    { concept: 2.2, fixation: 1.5, calc: 1.0, misread: 0.8, memory: 0.7, expression: 0.9 },
    trig:     { concept: 1.0, fixation: 0.8, calc: 1.2, misread: 0.7, memory: 2.0, expression: 0.8 },
    seq:      { concept: 0.9, fixation: 1.3, calc: 1.6, misread: 0.8, memory: 1.0, expression: 0.9 },
    ineq:     { concept: 1.0, fixation: 1.1, calc: 1.4, misread: 0.9, memory: 0.8, expression: 0.8 },
    geom:     { concept: 1.1, fixation: 0.9, calc: 0.8, misread: 1.2, memory: 1.0, expression: 1.3 },
    analytic: { concept: 1.3, fixation: 2.2, calc: 1.5, misread: 0.9, memory: 0.8, expression: 1.1 },
    prob:     { concept: 1.2, fixation: 0.7, calc: 0.9, misread: 1.4, memory: 0.7, expression: 1.0 },
    vector:   { concept: 1.0, fixation: 0.9, calc: 1.1, misread: 1.0, memory: 0.9, expression: 1.0 },
    complex:  { concept: 0.9, fixation: 0.7, calc: 1.3, misread: 0.8, memory: 1.0, expression: 0.7 }
  };

  // 思维习惯的缓慢相位漂移：近期观测可捕捉，全局平均频率不可
  const HABIT_PHASE = {
    concept: 0, fixation: 2.1, calc: 4.2,
    misread: 1.2, memory: 3.3, expression: 5.4
  };

  const OPP_PER_EXAM = 6;     // 假设每场考试每个知识点的练习机会数
  const N_EXAMS = 74;         // 每两周一次，约三年
  const HOLDOUT = 73;         // 最后一场作为验证集

  /* ---------- 数据生成 ---------- */
  function generateData(seed) {
    const rng = mulberry32(seed || 20261129);
    const exams = [];
    const start = Date.UTC(2024, 0, 15);
    const step = 14 * 86400000;

    for (let i = 0; i < N_EXAMS; i++) {
      const date = new Date(start + i * step).toISOString().slice(0, 10);
      const progress = i / (N_EXAMS - 1);
      const nErrors = 6 + Math.floor(rng() * 7); // 6~12 道错题
      const records = [];

      for (let j = 0; j < nErrors; j++) {
        // 采样知识点：后期对最薄弱点做轻度干预
        const tw = {};
        for (const t of TOPICS) {
          let w = ERROR_WEIGHT[t.id];
          if (progress > 0.6) {
            if (t.id === 'deriv') w *= 1 - 0.28 * (progress - 0.6) / 0.4;
            if (t.id === 'analytic') w *= 1 - 0.22 * (progress - 0.6) / 0.4;
          }
          tw[t.id] = w;
        }
        const topicId = weightedPick(rng, tw);

        // 采样错误类型：审题偏差随时间改善，思维定势保持顽固
        const ew = {};
        for (const e of ERROR_TYPES) {
          let w = AFFINITY[topicId][e.key] * TYPE_PRIOR[e.key];
          w *= 1 + 0.62 * Math.sin(i * 0.085 + HABIT_PHASE[e.key]);
          if (e.key === 'misread') w *= 1.5 - 0.9 * progress;
          if (e.key === 'fixation') w *= 1.18 - 0.10 * progress;
          if (e.key === 'concept') w *= 1.10 - 0.15 * progress;
          ew[e.key] = w;
        }
        const errorType = weightedPick(rng, ew);
        const difficulty = 2 + Math.floor(rng() * 4); // 2~5

        records.push({
          id: 'E' + i + '-' + j,
          exam: i,
          date: date,
          topic: topicId,
          type: errorType,
          difficulty: difficulty
        });
      }
      exams.push({ index: i, date: date, records: records });
    }
    return { seed: seed || 20261129, exams: exams };
  }

  /* ---------- 认知诊断 ---------- */
  function diagnose(data) {
    const exams = data.exams;
    const n = exams.length;
    const all = exams.reduce(function (acc, e) { return acc.concat(e.records); }, []);
    const recentExams = Math.ceil(n / 3);

    const topic = {};
    TOPICS.forEach(function (t) {
      topic[t.id] = {
        id: t.id, name: t.name, group: t.group, deps: t.deps,
        errors: 0, recentCount: 0, earlyCount: 0
      };
    });
    all.forEach(function (r) {
      const age = n - 1 - r.exam;
      const T = topic[r.topic];
      T.errors++;
      if (age < recentExams) T.recentCount++;
      if (r.exam < recentExams) T.earlyCount++;
    });
    TOPICS.forEach(function (t) {
      const T = topic[t.id];
      T.mastery = clamp(1 - T.errors / (n * OPP_PER_EXAM), 0.05, 0.99);
      T.currentMastery = clamp(1 - T.recentCount / (recentExams * OPP_PER_EXAM), 0.05, 0.99);
      T.share = T.errors / all.length;
      T.trend = T.recentCount - T.earlyCount;
    });

    const type = {};
    ERROR_TYPES.forEach(function (e) {
      type[e.key] = { key: e.key, name: e.name, color: e.color, desc: e.desc, count: 0, recent: 0, early: 0 };
    });
    all.forEach(function (r) {
      const age = n - 1 - r.exam;
      const T = type[r.type];
      T.count++;
      if (age < recentExams) T.recent++;
      if (r.exam < recentExams) T.early++;
    });
    ERROR_TYPES.forEach(function (e) {
      const T = type[e.key];
      T.share = T.count / all.length;
      T.trendPct = T.early > 0 ? (T.recent - T.early) / T.early : 0;
    });

    const matrix = {};
    TOPICS.forEach(function (t) {
      matrix[t.id] = {};
      ERROR_TYPES.forEach(function (e) { matrix[t.id][e.key] = 0; });
    });
    all.forEach(function (r) { matrix[r.topic][r.type]++; });

    const timeline = exams.map(function (ex) {
      const byType = {}, byTopic = {};
      ERROR_TYPES.forEach(function (e) { byType[e.key] = 0; });
      TOPICS.forEach(function (t) { byTopic[t.id] = 0; });
      ex.records.forEach(function (r) { byType[r.type]++; byTopic[r.topic]++; });
      return { date: ex.date, index: ex.index, errors: ex.records.length, byType: byType, byTopic: byTopic };
    });

    return {
      topic: topic, type: type, matrix: matrix, timeline: timeline,
      totalErrors: all.length, nExams: n, recentExams: recentExams
    };
  }

  /* ---------- 错误预测 + 留出验证 ---------- */
  function predict(data, holdoutIndex, opts) {
    const idx = typeof holdoutIndex === 'number' ? holdoutIndex : HOLDOUT;
    const options = typeof opts === 'number' ? { lambda: opts } : (opts || {});
    const exams = data.exams;
    const train = exams.slice(0, idx);
    const test = exams[idx];
    const n = train.length;
    const LAMBDA = typeof options.lambda === 'number' ? options.lambda : 0.08;
    // 默认关闭趋势/依赖因子：26 折回测显示纯时间衰减优于复杂模型
    const TREND_W = typeof options.trendW === 'number' ? options.trendW : 0;
    const DEP_W = typeof options.depW === 'number' ? options.depW : 0;
    const WINDOW = options.window || 12;

    const joint = {}, recentJ = {}, oldJ = {};
    const recentTopic = {}, oldTopic = {};
    TOPICS.forEach(function (t) {
      recentTopic[t.id] = 0; oldTopic[t.id] = 0;
      ERROR_TYPES.forEach(function (e) {
        const k = t.id + '|' + e.key;
        joint[k] = 0; recentJ[k] = 0; oldJ[k] = 0;
      });
    });
    let recentTotal = 0, oldTotal = 0;
    train.forEach(function (ex, i) {
      const age = n - 1 - i;
      const w = Math.exp(-LAMBDA * age);
      const inRecent = age < WINDOW;
      const inOld = age >= WINDOW && age < WINDOW * 2;
      ex.records.forEach(function (r) {
        const k = r.topic + '|' + r.type;
        joint[k] += w;
        if (inRecent) { recentJ[k]++; recentTopic[r.topic]++; recentTotal++; }
        else if (inOld) { oldJ[k]++; oldTopic[r.topic]++; oldTotal++; }
      });
    });

    // 知识依赖传播：先修知识点近期高频 -> 后继知识点风险提升
    const depBoost = {};
    TOPICS.forEach(function (t) {
      depBoost[t.id] = t.deps.reduce(function (s, d) {
        return s + (recentTopic[d] / Math.max(recentTotal, 1)) * 4;
      }, 0);
    });

    // 综合打分：衰减频率 × 趋势因子 × 依赖因子
    const score = {};
    let totalW = 0;
    Object.keys(joint).forEach(function (k) {
      const topic = k.split('|')[0];
      const r = recentJ[k] / Math.max(recentTotal, 1);
      const o = oldJ[k] / Math.max(oldTotal, 1);
      const trend = (r - o) / Math.max(o, 0.004);
      const boost = clamp(1 + TREND_W * trend + DEP_W * depBoost[topic], 0.45, 2.2);
      score[k] = joint[k] * boost;
      totalW += score[k];
    });

    const pairs = Object.keys(score).map(function (k) {
      const parts = k.split('|');
      return { key: k, topic: parts[0], type: parts[1], score: score[k], prob: score[k] / totalW };
    }).sort(function (a, b) { return b.score - a.score; });

    const topicScore = {};
    TOPICS.forEach(function (t) { topicScore[t.id] = 0; });
    pairs.forEach(function (p) { topicScore[p.topic] += p.score; });
    const topTopics = TOPICS.map(function (t) {
      return { id: t.id, name: t.name, score: topicScore[t.id], prob: topicScore[t.id] / totalW };
    }).sort(function (a, b) { return b.score - a.score; }).slice(0, 3);

    const topPairs = pairs.slice(0, 5);

    // 基线：不带时间衰减的全局频率
    const baseline = {};
    TOPICS.forEach(function (t) {
      ERROR_TYPES.forEach(function (e) { baseline[t.id + '|' + e.key] = 0; });
    });
    train.forEach(function (ex) {
      ex.records.forEach(function (r) { baseline[r.topic + '|' + r.type]++; });
    });
    const blPairs = Object.keys(baseline).map(function (k) {
      const parts = k.split('|');
      return { key: k, topic: parts[0], type: parts[1], score: baseline[k] };
    }).sort(function (a, b) { return b.score - a.score; }).slice(0, 5);

    const actualPairs = new Set(test.records.map(function (r) { return r.topic + '|' + r.type; }));
    const actualTopics = new Set(test.records.map(function (r) { return r.topic; }));
    function hitRate(list, actual, keyFn) {
      return list.filter(function (x) { return actual.has(keyFn(x)); }).length / list.length;
    }
    const metrics = {
      testDate: test.date,
      actualErrors: test.records.length,
      pairHit: hitRate(topPairs, actualPairs, function (x) { return x.key; }),
      topicHit: hitRate(topTopics, actualTopics, function (x) { return x.id; }),
      baselinePairHit: hitRate(blPairs, actualPairs, function (x) { return x.key; }),
      top5Coverage: topPairs.reduce(function (s, p) {
        return s + test.records.filter(function (r) { return r.topic + '|' + r.type === p.key; }).length;
      }, 0) / test.records.length
    };

    return {
      topPairs: topPairs, topTopics: topTopics, baseline: blPairs,
      metrics: metrics, actual: test.records, testExam: test
    };
  }

  /* ---------- 滚动回测（walk-forward validation） ---------- */
  function backtest(data, opts) {
    const options = opts || {};
    const warmup = options.warmup || Math.max(20, Math.floor(data.exams.length * 0.65));
    const predictOpts = {
      lambda: options.lambda, trendW: options.trendW,
      depW: options.depW, window: options.window
    };
    const rows = [];
    for (let i = warmup; i < data.exams.length; i++) {
      const p = predict(data, i, predictOpts);
      rows.push({
        date: p.metrics.testDate,
        pairHit: p.metrics.pairHit,
        topicHit: p.metrics.topicHit,
        baselinePairHit: p.metrics.baselinePairHit,
        top5Coverage: p.metrics.top5Coverage,
        actualErrors: p.metrics.actualErrors,
        predicted: p.topPairs.map(function (x) {
          return { topic: x.topic, type: x.type, prob: x.prob };
        })
      });
    }
    function avg(key) {
      return rows.reduce(function (s, r) { return s + r[key]; }, 0) / rows.length;
    }
    return {
      rows: rows,
      avg: {
        pairHit: avg('pairHit'),
        topicHit: avg('topicHit'),
        baselinePairHit: avg('baselinePairHit'),
        top5Coverage: avg('top5Coverage')
      },
      warmup: warmup, opts: predictOpts, n: rows.length
    };
  }

  /* ---------- 学习路径优化 ---------- */
  function optimize(data, diag) {
    const total = diag.totalErrors;

    const topicSorted = TOPICS.map(function (t) {
      return { id: t.id, name: t.name, count: diag.topic[t.id].errors, mastery: diag.topic[t.id].currentMastery };
    }).sort(function (a, b) { return b.count - a.count; });
    let cum = 0;
    const keyTopics = [];
    for (const t of topicSorted) {
      keyTopics.push(t.id);
      cum += t.count;
      if (cum / total >= 0.8) break;
    }

    const typeSorted = ERROR_TYPES.map(function (e) {
      return { key: e.key, name: e.name, color: e.color, count: diag.type[e.key].count };
    }).sort(function (a, b) { return b.count - a.count; });
    cum = 0;
    const keyTypes = [];
    for (const t of typeSorted) {
      keyTypes.push(t.key);
      cum += t.count;
      if (cum / total >= 0.8) break;
    }

    const REP_PER_PATTERN = 4;   // 每种错误模式挑 4 道代表题
    const MIN_PER_QUESTION = 0.2; // 每题 12 分钟
    const traditional = {
      review: total * MIN_PER_QUESTION,
      coverage: TOPICS.length * 4,
      total: total * MIN_PER_QUESTION + TOPICS.length * 4
    };
    const optimized = {
      patterns: keyTopics.length * keyTypes.length * REP_PER_PATTERN * MIN_PER_QUESTION,
      deep: keyTopics.length * 5,
      habits: keyTypes.length * 1.5,
      total: keyTopics.length * keyTypes.length * REP_PER_PATTERN * MIN_PER_QUESTION + keyTopics.length * 5 + keyTypes.length * 1.5
    };
    const reduction = 1 - optimized.total / traditional.total;

    // 掌握度仿真：针对性训练效率高于均匀复习
    const TRAD_RATE = 0.02, TRAD_HOURS = 4;
    const OPT_RATE = 0.18, OPT_HOURS = 7;
    const LIGHT_RATE = 0.02, LIGHT_HOURS = 0.5;
    const mastery = TOPICS.map(function (t) {
      const p = diag.topic[t.id].currentMastery;
      const isKey = keyTopics.indexOf(t.id) >= 0;
      const pTrad = p + (1 - p) * (1 - Math.exp(-TRAD_RATE * TRAD_HOURS));
      const pOpt = isKey
        ? p + (1 - p) * (1 - Math.exp(-OPT_RATE * OPT_HOURS))
        : p + (1 - p) * (1 - Math.exp(-LIGHT_RATE * LIGHT_HOURS));
      return { id: t.id, name: t.name, current: p, traditional: pTrad, optimized: pOpt, isKey: isKey };
    });
    function weightedMastery(arr) {
      let s = 0, w = 0;
      TOPICS.forEach(function (t) {
        const c = diag.topic[t.id].errors;
        s += arr.filter(function (x) { return x.id === t.id; })[0].v * c;
        w += c;
      });
      return s / w;
    }
    const toV = function (field) { return mastery.map(function (m) { return { id: m.id, v: m[field] }; }); };
    const weighted = {
      current: weightedMastery(toV('current')),
      traditional: weightedMastery(toV('traditional')),
      optimized: weightedMastery(toV('optimized'))
    };

    const path = keyTopics.map(function (id, i) {
      const t = TOPICS.filter(function (x) { return x.id === id; })[0];
      const prereq = t.deps.filter(function (d) { return keyTopics.indexOf(d) >= 0; });
      return {
        step: i + 1,
        id: id,
        name: t.name,
        prereq: prereq,
        hours: 5,
        focus: keyTypes.map(function (k) {
          return ERROR_TYPES.filter(function (e) { return e.key === k; })[0].name;
        }),
        reason: '累计错误贡献 ' + (diag.topic[id].share * 100).toFixed(1) + '% ，当前掌握度 ' +
          (diag.topic[id].currentMastery * 100).toFixed(0) + '%'
      };
    });

    return {
      keyTopics: keyTopics, keyTypes: keyTypes,
      topicSorted: topicSorted, typeSorted: typeSorted,
      traditional: traditional, optimized: optimized, reduction: reduction,
      mastery: mastery, weighted: weighted, path: path, totalErrors: total,
      params: { REP_PER_PATTERN, MIN_PER_QUESTION, TRAD_RATE, TRAD_HOURS, OPT_RATE, OPT_HOURS, LIGHT_RATE, LIGHT_HOURS }
    };
  }

  /* ---------- 外部导入数据适配 ---------- */
  // 接受 [{date, topic, type, difficulty}] 或二维数组
  function fromRecords(records, seed) {
    const byExam = {};
    const sorted = records.slice().sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); });
    sorted.forEach(function (r) {
      const d = String(r.date).slice(0, 10);
      if (!byExam[d]) byExam[d] = { index: Object.keys(byExam).length, date: d, records: [] };
      byExam[d].records.push({
        id: 'U' + byExam[d].records.length + '-' + d,
        exam: byExam[d].index,
        date: d,
        topic: r.topic,
        type: r.type,
        difficulty: Number(r.difficulty) || 3
      });
    });
    const exams = Object.keys(byExam).map(function (k) { return byExam[k]; });
    exams.forEach(function (e, i) { e.index = i; e.records.forEach(function (r) { r.exam = i; }); });
    if (!exams.length) throw new Error('没有可解析的错题记录');
    return { seed: seed || 0, exams: exams, imported: true };
  }

  function analyze(data) {
    const diag = diagnose(data);
    const holdout = data.exams.length - 1;
    const pred = predict(data, holdout);
    const opt = optimize(data, diag);
    const back = backtest(data);
    return { diag: diag, pred: pred, opt: opt, back: back, holdout: holdout, nExams: data.exams.length };
  }

  const Engine = {
    TOPICS: TOPICS, ERROR_TYPES: ERROR_TYPES,
    generateData: generateData, fromRecords: fromRecords,
    diagnose: diagnose, predict: predict, backtest: backtest, optimize: optimize, analyze: analyze,
    OPP_PER_EXAM: OPP_PER_EXAM
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
  global.Engine = Engine;
})(typeof window !== 'undefined' ? window : globalThis);
