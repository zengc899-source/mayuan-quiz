/* ==========================================================================
   STUDY PROGRESS, WRONG BOOK & FAVORITES STORE (ISOLATED BY CHANNEL)
   - Channel 'exam': 单选 + 判断 (期末主信道)
   - Channel 'multi': 多选 (完全隔离，不计入期末进度)
   ========================================================================== */

(function (global) {
  const STORAGE_KEY = "mayuan_obsidian_lab_v1";

  function defaultState() {
    return {
      version: 4,
      settings: {
        theme: "dark", // 'dark' | 'light'
        autoNextOnCorrect: false,
        shuffleOptions: true,
        autoRemoveWrongOnCorrect: false,
      },
      // Strictly separated progress stores
      progress: {
        exam: {},  // qid -> { lastReviewedAt, correctCount, wrongCount }
        multi: {}, // qid -> { lastReviewedAt, correctCount, wrongCount }
      },
      notes: {},      // qid -> string
      favorites: {},  // qid -> timestamp
      wrongBook: {},  // qid -> { count, lastWrongAt }
      sessions: {},   // sessionKey -> { queueIds, cursor, history, optionsCache, updatedAt }
      lastActiveSession: { exam: null, multi: null },
      mockHistory: [], // { ts, total, correct, wrongCount, score, durationSec }
      dailyStats: {},  // "YYYY-MM-DD" -> { exam: n, multi: n }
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
        version: 4,
        settings: {
          ...base.settings,
          ...(parsed.settings || {}),
          // Upgrade older v1/v2 saves to default shuffleOptions = true
          ...((parsed.version || 1) < 3 ? { shuffleOptions: true } : {}),
        },
        progress: {
          exam: (parsed.progress && parsed.progress.exam) || {},
          multi: (parsed.progress && parsed.progress.multi) || {},
        },
        notes: parsed.notes || {},
        favorites: parsed.favorites || {},
        wrongBook: parsed.wrongBook || {},
        sessions: parsed.sessions || {},
        lastActiveSession: {
          exam: (parsed.lastActiveSession && parsed.lastActiveSession.exam) || null,
          multi: (parsed.lastActiveSession && parsed.lastActiveSession.multi) || null,
        },
        mockHistory: Array.isArray(parsed.mockHistory) ? parsed.mockHistory : [],
        dailyStats: parsed.dailyStats || {},
      };
      // Ensure past mistakes from progress are preserved in wrongBook if missing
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

  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function recordAnswer(state, channel, qid, isCorrect, now = Date.now()) {
    const store = state.progress[channel];
    const prev = store[qid] || {
      lastReviewedAt: 0,
      correctCount: 0,
      wrongCount: 0,
    };

    if (isCorrect) {
      store[qid] = {
        ...prev,
        lastReviewedAt: now,
        correctCount: (prev.correctCount || 0) + 1,
      };
      if (state.settings.autoRemoveWrongOnCorrect && state.wrongBook[qid]) {
        delete state.wrongBook[qid];
      }
    } else {
      store[qid] = {
        ...prev,
        lastReviewedAt: now,
        wrongCount: (prev.wrongCount || 0) + 1,
      };
      const prevWb = state.wrongBook[qid];
      state.wrongBook[qid] = {
        count: (prevWb ? prevWb.count : 0) + 1,
        lastWrongAt: now,
      };
      // Auto-favorite any wrong question everywhere unless user manually unstars it
      state.favorites[qid] = now;
    }

    const tk = todayKey();
    if (!state.dailyStats[tk]) state.dailyStats[tk] = { exam: 0, multi: 0 };
    state.dailyStats[tk][channel] = (state.dailyStats[tk][channel] || 0) + 1;

    saveState(state);
    return { rec: store[qid] };
  }

  function injectMockWrongs(state, qids, now = Date.now()) {
    const store = state.progress.exam;
    qids.forEach((qid) => {
      const prev = store[qid] || { lastReviewedAt: 0, correctCount: 0, wrongCount: 0 };
      store[qid] = {
        ...prev,
        lastReviewedAt: now,
        wrongCount: (prev.wrongCount || 0) + 1,
      };
      const prevWb = state.wrongBook[qid];
      state.wrongBook[qid] = {
        count: (prevWb ? prevWb.count : 0) + 1,
        lastWrongAt: now,
      };
      // Auto-favorite mock exam wrong questions too
      state.favorites[qid] = now;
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

  function getChannelStats(state, channel, questions) {
    const store = state.progress[channel];
    let studied = 0;
    let totalCorrect = 0;
    let totalAttempts = 0;
    let wrongBookCount = 0;
    let favCount = 0;

    for (const q of questions) {
      const rec = store[q.id];
      if (rec) {
        studied++;
        totalCorrect += rec.correctCount || 0;
        totalAttempts += (rec.correctCount || 0) + (rec.wrongCount || 0);
      }
      if (state.wrongBook[q.id]) wrongBookCount++;
      if (state.favorites[q.id]) favCount++;
    }

    const unseen = questions.length - studied;
    const accuracy = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 1000) / 10 : 0;
    const todayCount = (state.dailyStats[todayKey()] && state.dailyStats[todayKey()][channel]) || 0;
    const bestMockScore =
      state.mockHistory && state.mockHistory.length > 0
        ? Math.max(...state.mockHistory.map((m) => m.score || 0))
        : null;

    return {
      total: questions.length,
      studied,
      unseen,
      accuracy,
      wrongBookCount,
      favCount,
      todayCount,
      bestMockScore,
    };
  }

  function saveSessionSnapshot(state, channel, key, snapshot) {
    if (!state.sessions) state.sessions = {};
    state.sessions[key] = { ...snapshot, updatedAt: Date.now() };
    if (!state.lastActiveSession) state.lastActiveSession = { exam: null, multi: null };
    state.lastActiveSession[channel] = key;
    saveState(state);
  }

  function clearSessionSnapshot(state, channel, key) {
    if (state.sessions && state.sessions[key]) {
      delete state.sessions[key];
    }
    if (state.lastActiveSession && state.lastActiveSession[channel] === key) {
      state.lastActiveSession[channel] = null;
    }
    saveState(state);
  }

  /**
   * Build shuffled mixed queue:
   * - prioritizeUnseen=true: all unseen questions shuffled first, then studied questions shuffled
   * - prioritizeUnseen=false: all questions completely shuffled
   */
  function buildMixedQueue(state, channel, questions, prioritizeUnseen = true) {
    if (!prioritizeUnseen) {
      return shuffleInPlace(questions.slice());
    }
    const store = state.progress[channel];
    const unseen = [];
    const seen = [];
    for (const q of questions) {
      if (store[q.id]) seen.push(q);
      else unseen.push(q);
    }
    shuffleInPlace(unseen);
    shuffleInPlace(seen);
    return [...unseen, ...seen];
  }

  global.EbbinghausEngine = {
    loadState,
    saveState,
    defaultState,
    recordAnswer,
    injectMockWrongs,
    toggleFavorite,
    removeFromWrongBook,
    getChannelStats,
    buildMixedQueue,
    saveSessionSnapshot,
    clearSessionSnapshot,
  };
})(window);
