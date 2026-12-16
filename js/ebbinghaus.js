/* ==========================================================================
   EBBINGHAUS SPACED-REPETITION ENGINE & ISOLATED CHANNEL STORAGE
   - Channel 'exam': 单选 + 判断 (期末主信道)
   - Channel 'multi': 多选 (完全隔离，不计入期末进度)
   ========================================================================== */

(function (global) {
  const STORAGE_KEY = "mayuan_obsidian_lab_v1";
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  // Normal Ebbinghaus vs Finals Sprint Compressed Curve
  const SCHEDULES = {
    normal: {
      id: "normal",
      code: "STD-CURVE",
      label: "常规艾宾浩斯",
      intervals: [5 * MIN, 30 * MIN, 12 * HOUR, 1 * DAY, 2 * DAY, 4 * DAY, 7 * DAY, 15 * DAY],
      labels: ["5分钟", "30分钟", "12小时", "1天", "2天", "4天", "7天", "15天"],
    },
    sprint: {
      id: "sprint",
      code: "SPRINT-2X",
      label: "考前冲刺压缩",
      intervals: [5 * MIN, 20 * MIN, 2 * HOUR, 8 * HOUR, 1 * DAY, 2 * DAY, 4 * DAY],
      labels: ["5分钟", "20分钟", "2小时", "8小时", "1天", "2天", "4天"],
    },
  };

  function defaultState() {
    return {
      version: 1,
      settings: {
        rhythm: "normal",
        autoNextOnCorrect: false,
        shuffleOptions: false,
      },
      // Strictly separated progress stores
      progress: {
        exam: {},  // qid -> { stage, dueAt, lastReviewedAt, correctCount, wrongCount, lapses }
        multi: {}, // qid -> { stage, dueAt, lastReviewedAt, correctCount, wrongCount, lapses }
      },
      notes: {}, // qid -> string
      favorites: {}, // qid -> timestamp
      wrongBook: {}, // qid -> { count, lastWrongAt }
      mockHistory: [], // { ts, total, correct, score, durationSec }
      dailyStats: {}, // "YYYY-MM-DD" -> { exam: n, multi: n }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const base = defaultState();
      const merged = {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings || {}) },
        progress: {
          exam: (parsed.progress && parsed.progress.exam) || {},
          multi: (parsed.progress && parsed.progress.multi) || {},
        },
        notes: parsed.notes || {},
        favorites: parsed.favorites || {},
        wrongBook: parsed.wrongBook || {},
        mockHistory: Array.isArray(parsed.mockHistory) ? parsed.mockHistory : [],
        dailyStats: parsed.dailyStats || {},
      };
      // One-time backfill of wrongBook from existing progress if wrongBook wasn't saved before
      if (!parsed.wrongBook) {
        ["exam", "multi"].forEach((ch) => {
          Object.entries(merged.progress[ch]).forEach(([qid, rec]) => {
            if (rec && rec.wrongCount > 0) {
              merged.wrongBook[qid] = {
                count: rec.wrongCount,
                lastWrongAt: rec.lastReviewedAt || Date.now(),
              };
            }
          });
        });
      }
      return merged;
    } catch (e) {
      return defaultState();
    }
  }

  function saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error("Failed to save state:", e);
    }
  }

  function todayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getSchedule(state) {
    return SCHEDULES[state.settings.rhythm] || SCHEDULES.normal;
  }

  function formatDuration(ms) {
    if (ms <= 0) return "已到期";
    if (ms < HOUR) return `${Math.max(1, Math.round(ms / MIN))} 分钟`;
    if (ms < DAY) return `${Math.round((ms / HOUR) * 10) / 10} 小时`;
    return `${Math.round((ms / DAY) * 10) / 10} 天`;
  }

  /**
   * Compute approximate Ebbinghaus retention R(t) = exp(-t / S) in [0, 1]
   */
  function estimateRetention(rec, schedule, now = Date.now()) {
    if (!rec || !rec.lastReviewedAt) return 0;
    const stageIdx = Math.min(Math.max(rec.stage - 1, 0), schedule.intervals.length - 1);
    // Stability S scaled so that at t = interval, retention ~ 0.72
    const interval = schedule.intervals[stageIdx] || 5 * MIN;
    const elapsed = Math.max(0, now - rec.lastReviewedAt);
    const stability = interval / 0.33;
    return Math.exp(-elapsed / stability);
  }

  /**
   * Record an answer in a specific channel ('exam' | 'multi')
   * Returns { rec, prevStage, nextIntervalMs, nextLabel }
   */
  function recordAnswer(state, channel, qid, isCorrect, now = Date.now()) {
    const schedule = getSchedule(state);
    const maxStage = schedule.intervals.length;
    const store = state.progress[channel];
    const prev = store[qid] || {
      stage: 0,
      dueAt: 0,
      lastReviewedAt: 0,
      correctCount: 0,
      wrongCount: 0,
      lapses: 0,
    };

    const prevStage = prev.stage;
    let nextStage;
    let intervalMs;

    if (isCorrect) {
      nextStage = Math.min(prevStage + 1, maxStage);
      intervalMs = schedule.intervals[nextStage - 1];
      store[qid] = {
        ...prev,
        stage: nextStage,
        dueAt: now + intervalMs,
        lastReviewedAt: now,
        correctCount: prev.correctCount + 1,
      };
    } else {
      // Wrong -> immediate reset to stage 0, reinforce in 5 minutes
      nextStage = 0;
      intervalMs = schedule.intervals[0];
      store[qid] = {
        ...prev,
        stage: 0,
        dueAt: now + intervalMs,
        lastReviewedAt: now,
        wrongCount: prev.wrongCount + 1,
        lapses: prev.lapses + 1,
      };
      const prevWb = state.wrongBook[qid];
      state.wrongBook[qid] = {
        count: (prevWb ? prevWb.count : 0) + 1,
        lastWrongAt: now,
      };
    }

    // Increment daily stat
    const tk = todayKey();
    if (!state.dailyStats[tk]) state.dailyStats[tk] = { exam: 0, multi: 0 };
    state.dailyStats[tk][channel] = (state.dailyStats[tk][channel] || 0) + 1;

    saveState(state);
    return {
      rec: store[qid],
      prevStage,
      nextIntervalMs: intervalMs,
      nextLabel: formatDuration(intervalMs),
    };
  }

  /**
   * Post-correct fine-tuning:
   * - 'lucky' ("蒙对降档"): hold/demote to prevStage, review again in 30m (or 20m sprint)
   * - 'easy'  ("秒杀跳级"): jump +2 stages from prevStage
   */
  function fineTuneCorrect(state, channel, qid, prevStage, kind, now = Date.now()) {
    const schedule = getSchedule(state);
    const maxStage = schedule.intervals.length;
    const store = state.progress[channel];
    const cur = store[qid];
    if (!cur) return null;

    let targetStage = cur.stage;
    let intervalMs;

    if (kind === "lucky") {
      targetStage = Math.max(1, prevStage);
      intervalMs = schedule.intervals[Math.min(1, schedule.intervals.length - 1)]; // 30m / 20m
    } else if (kind === "easy") {
      targetStage = Math.min(prevStage + 3, maxStage);
      intervalMs = schedule.intervals[targetStage - 1];
    } else {
      return null;
    }

    store[qid] = {
      ...cur,
      stage: targetStage,
      dueAt: now + intervalMs,
      lastReviewedAt: now,
    };
    saveState(state);
    return {
      rec: store[qid],
      nextIntervalMs: intervalMs,
      nextLabel: formatDuration(intervalMs),
    };
  }

  /**
   * Force-inject wrong questions from Mock Exam into Ebbinghaus stage 0 (due immediately)
   */
  function injectMockWrongs(state, qids, now = Date.now()) {
    const store = state.progress.exam;
    qids.forEach((qid) => {
      const prev = store[qid] || {
        stage: 0,
        dueAt: 0,
        lastReviewedAt: 0,
        correctCount: 0,
        wrongCount: 0,
        lapses: 0,
      };
      store[qid] = {
        ...prev,
        stage: 0,
        dueAt: now, // Due immediately for review
        lastReviewedAt: now,
        wrongCount: prev.wrongCount + 1,
        lapses: prev.lapses + 1,
      };
      const prevWb = state.wrongBook[qid];
      state.wrongBook[qid] = {
        count: (prevWb ? prevWb.count : 0) + 1,
        lastWrongAt: now,
      };
    });
    saveState(state);
  }

  function toggleFavorite(state, qid, now = Date.now()) {
    if (state.favorites[qid]) {
      delete state.favorites[qid];
      saveState(state);
      return false;
    }
    state.favorites[qid] = now;
    saveState(state);
    return true;
  }

  function removeFromWrongBook(state, qid) {
    if (state.wrongBook[qid]) {
      delete state.wrongBook[qid];
      saveState(state);
    }
  }

  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /**
   * Compute channel-wide telemetry stats
   */
  function getChannelStats(state, channel, questions, now = Date.now()) {
    const schedule = getSchedule(state);
    const maxStage = schedule.intervals.length;
    const store = state.progress[channel];

    let studied = 0;
    let dueNow = 0;
    let mastered = 0;
    let wrongEver = 0;
    let retentionSum = 0;

    for (const q of questions) {
      const rec = store[q.id];
      if (!rec) continue;
      studied++;
      if (rec.dueAt <= now) dueNow++;
      if (rec.stage >= Math.min(5, maxStage)) mastered++;
      if (rec.wrongCount > 0) wrongEver++;
      retentionSum += estimateRetention(rec, schedule, now);
    }

    const unseen = questions.length - studied;
    const avgRetention = studied > 0 ? Math.round((retentionSum / studied) * 1000) / 10 : 100;
    const todayCount = (state.dailyStats[todayKey()] && state.dailyStats[todayKey()][channel]) || 0;

    return {
      total: questions.length,
      studied,
      unseen,
      dueNow,
      mastered,
      wrongEver,
      avgRetention,
      todayCount,
      maxStage,
    };
  }

  /**
   * Build smart Ebbinghaus study queue:
   * 1. Overdue / due now (sorted by earliest dueAt)
   * 2. Unseen new questions (in natural chapter order)
   * 3. If all studied & none due, upcoming soonest questions for proactive review
   */
  function buildEbbinghausQueue(state, channel, questions, now = Date.now()) {
    const store = state.progress[channel];
    const due = [];
    const unseen = [];
    const upcoming = [];

    for (const q of questions) {
      const rec = store[q.id];
      if (!rec) {
        unseen.push(q);
      } else if (rec.dueAt <= now) {
        due.push({ q, dueAt: rec.dueAt, stage: rec.stage });
      } else {
        upcoming.push({ q, dueAt: rec.dueAt });
      }
    }

    // Shuffle due items within the same stage tier, and fully shuffle unseen items across all chapters
    shuffleInPlace(due);
    due.sort((a, b) => a.stage - b.stage);
    shuffleInPlace(unseen);
    upcoming.sort((a, b) => a.dueAt - b.dueAt);

    if (due.length > 0 || unseen.length > 0) {
      return {
        queue: [...due.map((x) => x.q), ...unseen],
        dueCount: due.length,
        unseenCount: unseen.length,
        isProactive: false,
      };
    }

    return {
      queue: upcoming.map((x) => x.q),
      dueCount: 0,
      unseenCount: 0,
      isProactive: true,
    };
  }

  global.EbbinghausEngine = {
    SCHEDULES,
    loadState,
    saveState,
    defaultState,
    getSchedule,
    formatDuration,
    estimateRetention,
    recordAnswer,
    fineTuneCorrect,
    injectMockWrongs,
    toggleFavorite,
    removeFromWrongBook,
    getChannelStats,
    buildEbbinghausQueue,
  };
})(window);
