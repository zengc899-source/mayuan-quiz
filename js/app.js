/* ==========================================================================
   OBSIDIAN // 马原刷题引擎主控制器
   - CH.01 期末主信道（单选 + 判断）
   - CH.02 多选沙盒（独立非考区）
   - 独立错题册模块 / 收藏夹 / 全库打乱混合 / 分章节专项 / 考前模拟考
   ========================================================================== */

(function () {
  const BANK = window.MAYUAN_BANK;
  const STORE = window.EbbinghausEngine;

  if (!BANK || !STORE) {
    document.getElementById("app").innerHTML =
      '<div class="empty-state">题库或存储模块加载失败，请确认 data/questions.js 存在。</div>';
    return;
  }

  const EXAM_QUESTIONS = BANK.questions.filter((q) => q.type === "single" || q.type === "judge");
  const MULTI_QUESTIONS = BANK.questions.filter((q) => q.type === "multi");
  const QUESTION_MAP = Object.fromEntries(BANK.questions.map((q) => [q.id, q]));

  let state = STORE.loadState();

  const ui = {
    channel: "exam", // 'exam' | 'multi'
    mode: "home",    // 'home' | 'mixed' | 'chapters' | 'wrongbook' | 'favorites' | 'mock'
    showSettings: false,
    toastTimer: null,
    autoNextTimer: null,

    // Wrong book module filters
    wrongFilterChapter: "all",
    wrongSort: "recent", // 'recent' | 'count'

    // Recite (背题) mode state
    reciteChapter: "all",
    reciteType: "all",
    reciteQuery: "",
    reciteHideAnswer: false,
    reciteRevealed: new Set(),

    // Active study session
    session: {
      key: null,
      label: "",
      source: "mixed", // 'mixed' | 'random' | 'chapter' | 'wrongbook' | 'favorites'
      chapterId: null,
      filterType: "all",   // 'all' | 'single' | 'judge'
      queue: [],
      cursor: 0,
      displayOptions: [],
      optionsCache: {},
      history: {}, // cursor -> { selected: [], submitted: true, isCorrect }
      selected: new Set(),
      submitted: false,
      isCorrect: false,
    },

    // Mock exam state (CH.01 exam only)
    mock: {
      phase: "setup", // 'setup' | 'running' | 'result'
      singleCount: 40,
      judgeCount: 10,
      durationMin: 30,
      questions: [],
      answers: {},
      cursor: 0,
      remainingSec: 0,
      timerId: null,
      reviewFilter: "wrong",
      resultSummary: null,
    },
  };

  function getChannelQuestions(ch = ui.channel) {
    return ch === "exam" ? EXAM_QUESTIONS : MULTI_QUESTIONS;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const existing = document.getElementById("app-toast");
    if (existing) existing.remove();
    clearTimeout(ui.toastTimer);
    const el = document.createElement("div");
    el.id = "app-toast";
    el.className = "toast mono";
    el.textContent = msg;
    document.body.appendChild(el);
    ui.toastTimer = setTimeout(() => el.remove(), 2200);
  }

  function clearAutoNext() {
    if (ui.autoNextTimer) {
      clearTimeout(ui.autoNextTimer);
      ui.autoNextTimer = null;
    }
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function prepareDisplayOptions(q) {
    if (!q) return [];
    if (q.type === "judge" || !state.settings.shuffleOptions) {
      return q.options.map((o) => ({ dispKey: o.key, origKey: o.key, text: o.text }));
    }
    const letters = ["A", "B", "C", "D", "E", "F"];
    return shuffleArray(q.options).map((o, idx) => ({
      dispKey: letters[idx],
      origKey: o.key,
      text: o.text,
    }));
  }

  /**
   * Remap hardcoded option letters (A-E) inside explanation/metaNote to match shuffled displayOptions
   * Uses lookbehind-free regex for 100% mobile WebView compatibility.
   */
  function remapExplanationLetters(text, displayOptions) {
    if (!text || !displayOptions || displayOptions.length === 0) return text;
    const map = {};
    let changed = false;
    displayOptions.forEach((o) => {
      map[o.origKey] = o.dispKey;
      if (o.origKey !== o.dispKey) changed = true;
    });
    if (!changed) return text;
    return text.replace(/(^|[^A-Za-z])([A-E]{1,5})(?![A-Za-z])/g, (_, prefix, letters) => {
      const mapped = letters.split("").map((ch) => map[ch] || ch);
      return prefix + (mapped.length > 1 ? mapped.sort().join("") : mapped[0]);
    });
  }

  function persistActiveSession() {
    if (!ui.session.key || ui.session.queue.length === 0) return;
    if (ui.session.cursor >= ui.session.queue.length) {
      STORE.clearSessionSnapshot(state, ui.channel, ui.session.key);
      return;
    }
    STORE.saveSessionSnapshot(state, ui.channel, ui.session.key, {
      key: ui.session.key,
      label: ui.session.label,
      source: ui.session.source,
      chapterId: ui.session.chapterId,
      queueIds: ui.session.queue.map((q) => q.id),
      cursor: ui.session.cursor,
      history: ui.session.history,
      optionsCache: ui.session.optionsCache,
    });
  }

  function restoreSessionSnapshot(key) {
    const snap = state.sessions && state.sessions[key];
    if (!snap || !Array.isArray(snap.queueIds) || snap.queueIds.length === 0) return false;
    const queue = snap.queueIds.map((id) => QUESTION_MAP[id]).filter(Boolean);
    if (queue.length === 0 || snap.cursor >= queue.length) return false;

    clearAutoNext();
    const cursor = Math.max(0, Math.min(snap.cursor || 0, queue.length - 1));
    const optionsCache = snap.optionsCache || {};
    if (!optionsCache[cursor]) optionsCache[cursor] = prepareDisplayOptions(queue[cursor]);
    const history = snap.history || {};
    const saved = history[cursor];

    ui.session = {
      ...ui.session,
      key,
      label: snap.label || "继续刷题",
      source: snap.source || "mixed",
      chapterId: snap.chapterId ?? null,
      queue,
      cursor,
      displayOptions: optionsCache[cursor],
      optionsCache,
      history,
      selected: saved ? new Set(saved.selected) : new Set(),
      submitted: !!saved,
      isCorrect: saved ? !!saved.isCorrect : false,
    };
    return true;
  }

  function initSessionQueue(key, label, source, queue, extra = {}) {
    clearAutoNext();
    const firstOpts = prepareDisplayOptions(queue[0]);
    ui.session = {
      ...ui.session,
      key,
      label,
      source,
      chapterId: extra.chapterId ?? null,
      queue,
      cursor: 0,
      displayOptions: firstOpts,
      optionsCache: queue.length ? { 0: firstOpts } : {},
      history: {},
      selected: new Set(),
      submitted: false,
      isCorrect: false,
    };
    persistActiveSession();
  }

  function startMixedSession(prioritizeUnseen = true, forceFresh = false) {
    const key = `${ui.channel}:${prioritizeUnseen ? "mixed" : "random"}`;
    const label = prioritizeUnseen ? "全部混合刷题" : "全库随机刷题";
    if (!forceFresh && restoreSessionSnapshot(key)) {
      return;
    }
    const qs = STORE.buildMixedQueue(state, ui.channel, getChannelQuestions(), prioritizeUnseen);
    initSessionQueue(key, label, prioritizeUnseen ? "mixed" : "random", qs);
  }

  function startChapterSession(chapterId, modeKind = "normal", forceFresh = false) {
    const chObj = BANK.chapters.find((c) => c.id === chapterId);
    const chName = chObj ? chObj.short : "全部章节";
    const typeTag = ui.channel === "exam" ? ui.session.filterType : "multi";
    const key = `${ui.channel}:ch:${chapterId || "all"}:${typeTag}:${modeKind}`;

    if (!forceFresh && restoreSessionSnapshot(key)) {
      return;
    }

    const store = state.progress[ui.channel];
    let qs = getChannelQuestions().filter((q) => !chapterId || q.chapterId === chapterId);
    if (ui.channel === "exam" && ui.session.filterType !== "all") {
      qs = qs.filter((q) => q.type === ui.session.filterType);
    }

    let label = chName;
    if (modeKind === "wrong") {
      qs = shuffleArray(qs.filter((q) => state.wrongBook[q.id]));
      label = `${chName} · 错题`;
    } else if (modeKind === "unseen") {
      const unseen = qs.filter((q) => !store[q.id]);
      qs = unseen.length > 0 ? unseen : qs;
      label = `${chName} · 未做`;
    }

    if (qs.length === 0) {
      showToast("该条件下暂无题目");
      return;
    }
    initSessionQueue(key, label, "chapter", qs, { chapterId });
  }

  function getChannelWrongQuestions(chapterFilter = "all", sortMode = "recent") {
    let qs = getChannelQuestions().filter((q) => state.wrongBook[q.id]);
    if (chapterFilter && chapterFilter !== "all") {
      qs = qs.filter((q) => q.chapterId === chapterFilter);
    }
    return qs.sort((a, b) => {
      const wa = state.wrongBook[a.id];
      const wb = state.wrongBook[b.id];
      if (sortMode === "count") {
        return (wb.count || 0) - (wa.count || 0) || (wb.lastWrongAt || 0) - (wa.lastWrongAt || 0);
      }
      return (wb.lastWrongAt || 0) - (wa.lastWrongAt || 0) || (wb.count || 0) - (wa.count || 0);
    });
  }

  function getChannelFavoriteQuestions() {
    return getChannelQuestions()
      .filter((q) => state.favorites[q.id])
      .sort((a, b) => (state.favorites[b.id] || 0) - (state.favorites[a.id] || 0));
  }

  function startNotebookDrill(kind) {
    const list =
      kind === "wrongbook"
        ? getChannelWrongQuestions(ui.wrongFilterChapter, ui.wrongSort)
        : getChannelFavoriteQuestions();
    if (list.length === 0) {
      showToast(kind === "wrongbook" ? "当前筛选下暂无错题" : "当前信道暂无收藏题目");
      return;
    }
    const key = `${ui.channel}:${kind}`;
    const label = kind === "wrongbook" ? "错题册重刷" : "收藏夹重刷";
    ui.mode = "mixed";
    initSessionQueue(key, label, kind, shuffleArray(list));
    render();
  }

  function currentQuestion() {
    return ui.session.queue[ui.session.cursor] || null;
  }

  function moveQuestion(delta) {
    clearAutoNext();
    const nextIdx = ui.session.cursor + delta;
    if (nextIdx < 0) return;
    if (nextIdx >= ui.session.queue.length) {
      ui.session.cursor = ui.session.queue.length;
      persistActiveSession();
      render();
      return;
    }
    ui.session.cursor = nextIdx;
    const q = currentQuestion();
    if (!ui.session.optionsCache[nextIdx]) {
      ui.session.optionsCache[nextIdx] = prepareDisplayOptions(q);
    }
    ui.session.displayOptions = ui.session.optionsCache[nextIdx];

    // Lock previously answered question: restore exact history instead of resetting
    const saved = ui.session.history[nextIdx];
    if (saved) {
      ui.session.selected = new Set(saved.selected);
      ui.session.submitted = true;
      ui.session.isCorrect = saved.isCorrect;
    } else {
      ui.session.selected = new Set();
      ui.session.submitted = false;
      ui.session.isCorrect = false;
    }
    persistActiveSession();
    render();
  }

  function evaluateCurrentAnswer() {
    const q = currentQuestion();
    if (!q || ui.session.submitted) return;
    if (ui.session.selected.size === 0) return;

    const pickedOrig = Array.from(ui.session.selected).sort().join("");
    const isCorrect = pickedOrig === q.answer;

    STORE.recordAnswer(state, ui.channel, q.id, isCorrect);
    ui.session.submitted = true;
    ui.session.isCorrect = isCorrect;

    // Persist into session history so navigating back locks this question
    ui.session.history[ui.session.cursor] = {
      selected: Array.from(ui.session.selected),
      submitted: true,
      isCorrect,
    };
    persistActiveSession();

    render();

    if (isCorrect && state.settings.autoNextOnCorrect) {
      clearAutoNext();
      ui.autoNextTimer = setTimeout(() => {
        if (ui.session.submitted && ui.session.isCorrect) {
          moveQuestion(1);
        }
      }, 750);
    }
  }

  function handleOptionClick(origKey) {
    const q = currentQuestion();
    if (!q || ui.session.submitted) return;

    if (q.type === "multi") {
      if (ui.session.selected.has(origKey)) ui.session.selected.delete(origKey);
      else ui.session.selected.add(origKey);
      render();
    } else {
      ui.session.selected = new Set([origKey]);
      evaluateCurrentAnswer();
    }
  }

  // ---------------- MOCK EXAM ENGINE (CH.01 ONLY) ----------------
  function stopMockTimer() {
    if (ui.mock.timerId) {
      clearInterval(ui.mock.timerId);
      ui.mock.timerId = null;
    }
  }

  function startMockExam() {
    stopMockTimer();
    const singles = shuffleArray(EXAM_QUESTIONS.filter((q) => q.type === "single"));
    const judges = shuffleArray(EXAM_QUESTIONS.filter((q) => q.type === "judge"));
    const sCount = Math.min(Math.max(1, Number(ui.mock.singleCount) || 40), singles.length);
    const jCount = Math.min(Math.max(0, Number(ui.mock.judgeCount) || 10), judges.length);
    const dur = Math.min(Math.max(5, Number(ui.mock.durationMin) || 30), 180);

    ui.mock.singleCount = sCount;
    ui.mock.judgeCount = jCount;
    ui.mock.durationMin = dur;
    ui.mock.questions = [...singles.slice(0, sCount), ...judges.slice(0, jCount)];
    ui.mock.optionsMap = {};
    ui.mock.questions.forEach((q) => {
      ui.mock.optionsMap[q.id] = prepareDisplayOptions(q);
    });
    ui.mock.answers = {};
    ui.mock.cursor = 0;
    ui.mock.remainingSec = dur * 60;
    ui.mock.phase = "running";
    ui.mock.resultSummary = null;

    ui.mock.timerId = setInterval(() => {
      ui.mock.remainingSec--;
      const timerEl = document.getElementById("mock-timer-readout");
      if (timerEl) timerEl.textContent = formatClock(ui.mock.remainingSec);
      if (ui.mock.remainingSec <= 0) submitMockExam(true);
    }, 1000);
    render();
  }

  function submitMockExam(autoSubmit = false) {
    stopMockTimer();
    const qs = ui.mock.questions;
    let correct = 0;
    const wrongIds = [];

    qs.forEach((q) => {
      const ans = ui.mock.answers[q.id];
      if (ans === q.answer) {
        correct++;
        STORE.recordAnswer(state, "exam", q.id, true);
      } else {
        wrongIds.push(q.id);
      }
    });

    if (wrongIds.length > 0) {
      STORE.injectMockWrongs(state, wrongIds);
    }

    const score = Math.round((correct / qs.length) * 100);
    const usedSec = ui.mock.durationMin * 60 - Math.max(0, ui.mock.remainingSec);
    const record = {
      ts: Date.now(),
      total: qs.length,
      correct,
      wrongCount: wrongIds.length,
      score,
      durationSec: usedSec,
    };
    state.mockHistory.unshift(record);
    if (state.mockHistory.length > 15) state.mockHistory.length = 15;
    STORE.saveState(state);

    ui.mock.resultSummary = { ...record, wrongIds };
    ui.mock.phase = "result";
    ui.mock.reviewFilter = wrongIds.length > 0 ? "wrong" : "all";
    showToast(
      autoSubmit
        ? `时间到已自动交卷 · ${wrongIds.length} 道错题已收录错题册`
        : `交卷完成 · ${wrongIds.length} 道错题已收录错题册`
    );
    render();
  }

  function formatClock(sec) {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  // ---------------- RENDER COMPONENTS ----------------
  function renderHeader() {
    return `
      <header class="telemetry-bar">
        <div class="brand-group">
          <span class="status-led"></span>
          <span class="brand-title">马原刷题</span>
        </div>

        <div class="channel-switch" role="tablist">
          <button class="channel-btn ${ui.channel === "exam" ? "active-exam" : ""}" data-action="switch-channel" data-channel="exam">
            期末必考（单选+判断）
          </button>
          <button class="channel-btn ${ui.channel === "multi" ? "active-multi" : ""}" data-action="switch-channel" data-channel="multi">
            多选练习（不考）
          </button>
        </div>

        <div class="bar-actions">
          <button class="icon-btn" data-action="open-settings">⚙ 设置</button>
        </div>
      </header>
    `;
  }

  function renderModeStrip(stats) {
    const isExam = ui.channel === "exam";
    return `
      ${
        !isExam
          ? `<div class="sandbox-banner">
              <div><strong>多选独立区</strong> · 期末不考，进度与错题均与主考区完全分开（共 ${MULTI_QUESTIONS.length} 题）。</div>
            </div>`
          : ""
      }
      <div class="mode-strip">
        <div class="mode-tabs">
          <button class="mode-tab ${ui.mode === "home" ? "active" : ""}" data-action="switch-mode" data-mode="home">
            <span>主页</span>
          </button>
          <button class="mode-tab ${ui.mode === "mixed" && ui.session.source !== "wrongbook" && ui.session.source !== "favorites" ? "active" : ""}" data-action="switch-mode" data-mode="mixed">
            <span>混合刷题</span>
            <span class="badge-count">${stats.unseen}</span>
          </button>
          <button class="mode-tab ${ui.mode === "recite" ? "active" : ""}" data-action="switch-mode" data-mode="recite">
            <span>背题</span>
          </button>
          <button class="mode-tab ${ui.mode === "wrongbook" || (ui.mode === "mixed" && ui.session.source === "wrongbook") ? "active" : ""}" data-action="switch-mode" data-mode="wrongbook">
            <span>错题册</span>
            <span class="badge-count">${stats.wrongBookCount}</span>
          </button>
          <button class="mode-tab ${ui.mode === "favorites" || (ui.mode === "mixed" && ui.session.source === "favorites") ? "active" : ""}" data-action="switch-mode" data-mode="favorites">
            <span>收藏夹</span>
            <span class="badge-count">${stats.favCount}</span>
          </button>
          ${
            isExam
              ? `<button class="mode-tab ${ui.mode === "mock" ? "active" : ""}" data-action="switch-mode" data-mode="mock">
                  <span>模拟考</span>
                </button>`
              : ""
          }
        </div>
      </div>
    `;
  }

  function getQuestionAccuracy(qid) {
    const rec = state.progress[ui.channel][qid];
    if (!rec) return { attempts: 0, correct: 0, wrong: 0, pct: null, tone: "" };
    const correct = rec.correctCount || 0;
    const wrong = rec.wrongCount || 0;
    const attempts = correct + wrong;
    if (attempts === 0) return { attempts: 0, correct: 0, wrong: 0, pct: null, tone: "" };
    const pct = Math.round((correct / attempts) * 100);
    const tone = pct >= 80 ? "high" : pct >= 50 ? "mid" : "low";
    return { attempts, correct, wrong, pct, tone };
  }

  function renderSidebar(stats, q) {
    const acc = q ? getQuestionAccuracy(q.id) : null;
    const progressPct = stats.total ? Math.round((stats.studied / stats.total) * 100) : 0;

    return `
      <aside class="sidebar-stack">
        <div class="panel panel-compact">
          <div class="scope-title">
            <span>刷题统计</span>
            <span style="color:var(--ch-accent);">${stats.studied}/${stats.total}（${progressPct}%）</span>
          </div>
          <div class="progress-track" style="height:6px;margin-bottom:12px;">
            <div class="progress-fill" style="width:${progressPct}%"></div>
          </div>
          <div class="metric-grid">
            <div class="metric-cell">
              <div class="metric-label">总正确率</div>
              <div class="metric-value ok">${stats.accuracy}%</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label">今日已刷</div>
              <div class="metric-value accent">${stats.todayCount}</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label">错题册</div>
              <div class="metric-value" style="color:var(--sig-err);">${stats.wrongBookCount}</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label">收藏夹</div>
              <div class="metric-value" style="color:#fbbf24;">${stats.favCount}</div>
            </div>
          </div>
        </div>

        ${
          q
            ? `<div class="panel panel-compact">
                <div class="scope-title">
                  <span>本题记录</span>
                  <span style="color:${acc.pct === null ? "var(--text-muted)" : acc.pct >= 80 ? "var(--sig-ok)" : acc.pct >= 50 ? "#fbbf24" : "var(--sig-err)"};font-weight:700;">
                    ${acc.pct === null ? "首次作答" : `正确率 ${acc.pct}%`}
                  </span>
                </div>
                ${
                  acc.pct !== null
                    ? `<div class="progress-track" style="height:5px;margin-bottom:9px;">
                        <div class="progress-fill" style="width:${acc.pct}%;background:${acc.pct >= 80 ? "var(--sig-ok)" : acc.pct >= 50 ? "#f59e0b" : "var(--sig-err)"};"></div>
                      </div>`
                    : ""
                }
                <div style="font-size:12px;color:var(--text-secondary);display:flex;justify-content:space-between;">
                  <span>答对 <strong style="color:var(--sig-ok);">${acc.correct}</strong> 次</span>
                  <span>答错 <strong style="color:var(--sig-err);">${acc.wrong}</strong> 次</span>
                </div>
              </div>`
            : ""
        }
      </aside>
    `;
  }

  function renderQuestionDeck() {
    const q = currentQuestion();
    if (!q) {
      return `
        <div class="panel empty-state">
          <div class="mono" style="font-size:14px;color:var(--sig-ok);font-weight:700;">● 本轮刷题已完成</div>
          <p style="margin:10px 0 18px;font-size:14px;">当前队列中的题目已全部刷完！</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button class="btn-primary" data-action="go-home">返回主页</button>
            <button class="btn-ghost" data-action="switch-mode" data-mode="wrongbook">去看看错题册</button>
          </div>
        </div>
      `;
    }

    const typeLabel = q.type === "single" ? "单选题" : q.type === "multi" ? "多选题" : "判断题";
    const isStarred = !!state.favorites[q.id];
    const inWrongBook = !!state.wrongBook[q.id];
    const acc = getQuestionAccuracy(q.id);
    const sourceBadge =
      ui.session.source === "mixed"
        ? "全库打乱混合"
        : ui.session.source === "random"
        ? "全库随机混合"
        : ui.session.source === "wrongbook"
        ? "错题册专练"
        : ui.session.source === "favorites"
        ? "收藏夹专练"
        : "";
    const answerDisplay =
      q.type === "judge"
        ? q.answer === "T"
          ? "正确（√）"
          : "错误（×）"
        : ui.session.displayOptions
            .filter((o) => q.answer.includes(o.origKey))
            .map((o) => o.dispKey)
            .join("");

    return `
      <div class="panel">
        <div class="panel-header">
          <div class="q-meta-tags">
            <button class="btn-ghost" style="padding:3px 9px;font-size:11.5px;" data-action="go-home">← 主页</button>
            <span class="q-tag accent">${typeLabel}</span>
            <span class="q-tag">${escapeHtml(q.chapterShort)}</span>
            <span class="q-acc-pill ${acc.tone}">
              ${acc.pct === null ? "新题" : `正确率 ${acc.pct}% (${acc.correct}/${acc.attempts})`}
            </span>
            ${ui.session.submitted ? `<span class="locked-pill">已作答</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button class="btn-ghost" style="padding:4px 9px;font-size:11.5px;" data-action="restart-session" title="保留历史统计，重新开始本轮">
              重开本轮
            </button>
            <button class="star-btn ${isStarred ? "starred" : ""}" data-action="toggle-star" data-qid="${q.id}">
              ${isStarred ? "★ 已收藏" : "☆ 收藏"}
            </button>
            <div style="color:var(--ch-accent);font-weight:700;">
              ${ui.session.cursor + 1} / ${ui.session.queue.length}
            </div>
          </div>
        </div>

        <div class="q-stem">${escapeHtml(q.stem)}</div>
        ${q.metaNote ? `<div class="q-meta-note">⚠ ${escapeHtml(remapExplanationLetters(q.metaNote, ui.session.displayOptions))}</div>` : ""}

        <div class="options-list">
          ${ui.session.displayOptions
            .map((opt) => {
              const isSelected = ui.session.selected.has(opt.origKey);
              const isAnswerOpt = q.answer.includes(opt.origKey);
              let stateCls = "";

              if (ui.session.submitted) {
                if (isAnswerOpt && isSelected) stateCls = "correct";
                else if (isAnswerOpt && !isSelected) stateCls = q.type === "multi" ? "missed" : "correct";
                else if (!isAnswerOpt && isSelected) stateCls = "wrong";
              } else if (isSelected) {
                stateCls = "selected";
              }

              const keyLabel = q.type === "judge" ? (opt.origKey === "T" ? "√" : "×") : opt.dispKey;
              return `
                <button class="opt-btn ${stateCls}" data-action="pick-option" data-key="${opt.origKey}" ${ui.session.submitted ? "disabled" : ""}>
                  <span class="keycap mono">${keyLabel}</span>
                  <span class="opt-text">${escapeHtml(opt.text)}</span>
                </button>
              `;
            })
            .join("")}
        </div>

        ${
          ui.session.submitted && q.explanation
            ? `<div class="explain-box ${ui.session.isCorrect ? "" : "err-tone"}">
                <div class="explain-head">
                  <span>考点解析</span>
                  <span>答案：${answerDisplay}</span>
                </div>
                <div class="explain-body">${escapeHtml(remapExplanationLetters(q.explanation, ui.session.displayOptions))}</div>
              </div>`
            : ""
        }

        <div class="deck-footer">
          ${
            !ui.session.submitted
              ? q.type === "multi"
                ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                     ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                     <span style="font-size:12px;color:var(--text-muted);">已选 ${ui.session.selected.size} 项</span>
                   </div>
                   <button class="btn-primary" data-action="submit-multi" ${ui.session.selected.size === 0 ? "disabled" : ""}>确认答案</button>`
                : `<div style="display:flex;gap:8px;">
                     ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                   </div>
                   <button class="btn-ghost" data-action="next-q">跳过 →</button>`
              : `<div class="signal-readout ${ui.session.isCorrect ? "ok" : "err"}">
                  ${
                    ui.session.isCorrect
                      ? `✓ 回答正确`
                      : `✗ 回答错误 · 正确答案：${answerDisplay}`
                  }
                </div>
                <div class="tune-group">
                  ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                  ${
                    ui.session.isCorrect && inWrongBook
                      ? `<button class="btn-ghost active-ok" data-action="remove-wrong" data-qid="${q.id}">移出错题册</button>`
                      : ""
                  }
                  <button class="btn-primary" data-action="next-q">下一题 →</button>
                </div>`
          }
        </div>
      </div>
    `;
  }

  function renderChaptersOverview() {
    const chQsAll = getChannelQuestions();
    const store = state.progress[ui.channel];
    const typeTag = ui.channel === "exam" ? ui.session.filterType : "multi";

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:12px;">
        ${
          ui.channel === "exam"
            ? `<div class="panel-header" style="padding-bottom:10px;">
                <div class="filter-row">
                  <span style="margin-right:4px;">题型：</span>
                  ${["all:全部题型", "single:仅单选", "judge:仅判断"]
                    .map((item) => {
                      const [val, lbl] = item.split(":");
                      return `<button class="chip-btn ${ui.session.filterType === val ? "active" : ""}" data-action="set-filter-type" data-val="${val}">${lbl}</button>`;
                    })
                    .join("")}
                </div>
                <span style="font-size:12px;color:var(--text-muted);">退出自动保存进度，下次接着刷</span>
              </div>`
            : ""
        }

        <div class="chapter-list">
          ${BANK.chapters
            .map((ch) => {
              let qs = chQsAll.filter((q) => q.chapterId === ch.id);
              if (ui.channel === "exam" && ui.session.filterType !== "all") {
                qs = qs.filter((q) => q.type === ui.session.filterType);
              }
              const studied = qs.filter((q) => store[q.id]).length;
              const unseen = qs.length - studied;
              const wrong = qs.filter((q) => state.wrongBook[q.id]).length;

              let chCorrect = 0;
              let chAttempts = 0;
              qs.forEach((q) => {
                const r = store[q.id];
                if (r) {
                  chCorrect += r.correctCount || 0;
                  chAttempts += (r.correctCount || 0) + (r.wrongCount || 0);
                }
              });
              const chAcc = chAttempts > 0 ? Math.round((chCorrect / chAttempts) * 100) : null;
              const pct = qs.length ? Math.round((studied / qs.length) * 100) : 0;

              // Check if there is an unfinished saved session for this chapter
              const normalKey = `${ui.channel}:ch:${ch.id}:${typeTag}:normal`;
              const unseenKey = `${ui.channel}:ch:${ch.id}:${typeTag}:unseen`;
              const savedSnap =
                (state.sessions && state.sessions[normalKey]) ||
                (state.sessions && state.sessions[unseenKey]) ||
                null;
              const hasResume =
                savedSnap &&
                Array.isArray(savedSnap.queueIds) &&
                savedSnap.cursor < savedSnap.queueIds.length;
              const resumeMode =
                state.sessions && state.sessions[normalKey] ? "normal" : "unseen";

              return `
                <div class="chapter-row">
                  <div class="chapter-row-main">
                    <div class="chapter-row-title">
                      <span style="color:var(--ch-accent);font-weight:700;font-size:13px;">${ch.short}</span>
                      <span style="color:var(--text-strong);font-weight:600;font-size:14px;">${escapeHtml(ch.title.replace(/^[^·]+·\s*/, ""))}</span>
                    </div>
                    <div class="progress-track" style="height:5px;">
                      <div class="progress-fill" style="width:${pct}%"></div>
                    </div>
                    <div class="chapter-row-meta">
                      <span>已做 ${studied}/${qs.length}</span>
                      <span>${chAcc === null ? "未作答" : `正确率 ${chAcc}%`}</span>
                      ${wrong > 0 ? `<span style="color:var(--sig-err);">错题 ${wrong}</span>` : ""}
                    </div>
                  </div>

                  <div class="chapter-row-actions">
                    ${
                      hasResume
                        ? `<button class="btn-primary" style="padding:7px 13px;font-size:12.5px;" data-action="open-chapter" data-chapter="${ch.id}" data-kind="${resumeMode}">
                            继续刷 (${savedSnap.cursor + 1}/${savedSnap.queueIds.length})
                          </button>`
                        : unseen > 0 && studied > 0
                        ? `<button class="btn-primary" style="padding:7px 13px;font-size:12.5px;" data-action="open-chapter" data-chapter="${ch.id}" data-kind="unseen">
                            刷未做 (${unseen})
                          </button>`
                        : `<button class="btn-primary" style="padding:7px 13px;font-size:12.5px;" data-action="open-chapter" data-chapter="${ch.id}" data-kind="normal">
                            ${studied === qs.length && qs.length > 0 ? "再刷一遍" : "开始刷题"}
                          </button>`
                    }
                    ${
                      wrong > 0
                        ? `<button class="btn-ghost" style="padding:7px 11px;font-size:12px;color:var(--sig-err);border-color:rgba(239,68,68,0.4);" data-action="open-chapter" data-chapter="${ch.id}" data-kind="wrong">
                            刷错题 (${wrong})
                          </button>`
                        : ""
                    }
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  function renderNotebookView(kind) {
    const isWrong = kind === "wrongbook";
    const allWrong = isWrong ? getChannelWrongQuestions("all", ui.wrongSort) : [];
    const list = isWrong
      ? getChannelWrongQuestions(ui.wrongFilterChapter, ui.wrongSort)
      : getChannelFavoriteQuestions();
    const title = isWrong ? "错题册" : "收藏夹";

    if ((isWrong && allWrong.length === 0) || (!isWrong && list.length === 0)) {
      return `
        <div class="panel empty-state">
          <div class="mono" style="font-size:14px;color:var(--ch-accent);font-weight:700;">${title}</div>
          <p style="margin:12px 0 18px;font-size:13.5px;">
            ${isWrong ? "当前信道还没有错题记录，平时刷题和模拟考做错的题目都会自动收录到这里。" : "还没有收藏任何题目。刷题时点击右上角「☆ 收藏」或按 S 键即可加入收藏夹。"}
          </p>
          <button class="btn-primary" data-action="go-home">返回主页刷题 →</button>
        </div>
      `;
    }

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:14px;">
        <div class="panel-header">
          <div class="q-meta-tags">
            <button class="btn-ghost" style="padding:3px 9px;font-size:11.5px;" data-action="go-home">← 返回主页</button>
            <span class="mono" style="color:var(--ch-accent);font-weight:700;">${title}（${list.length} 题）</span>
          </div>
          <button class="btn-primary" data-action="drill-notebook" data-kind="${kind}" ${list.length === 0 ? "disabled" : ""}>
            ${isWrong ? `打乱重刷这 ${list.length} 道错题 →` : `打乱重刷全部收藏 →`}
          </button>
        </div>

        ${
          isWrong
            ? `<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;align-items:center;">
                <div class="filter-row">
                  <button class="chip-btn ${ui.wrongFilterChapter === "all" ? "active" : ""}" data-action="set-wrong-chapter" data-val="all">全部章节 (${allWrong.length})</button>
                  ${BANK.chapters
                    .map((ch) => {
                      const cnt = allWrong.filter((q) => q.chapterId === ch.id).length;
                      if (cnt === 0) return "";
                      return `<button class="chip-btn ${ui.wrongFilterChapter === ch.id ? "active" : ""}" data-action="set-wrong-chapter" data-val="${ch.id}">${ch.short} (${cnt})</button>`;
                    })
                    .join("")}
                </div>
                <div class="filter-row">
                  <button class="chip-btn ${ui.wrongSort === "recent" ? "active" : ""}" data-action="set-wrong-sort" data-val="recent">按最近出错</button>
                  <button class="chip-btn ${ui.wrongSort === "count" ? "active" : ""}" data-action="set-wrong-sort" data-val="count">按错得最多</button>
                </div>
              </div>`
            : ""
        }

        ${
          list.length === 0
            ? `<div class="empty-state" style="padding:24px;">该章节目前没有错题。</div>`
            : `<div class="notebook-list">
                ${list
                  .map((q, i) => {
                    const typeLabel = q.type === "single" ? "单选" : q.type === "multi" ? "多选" : "判断";
                    const isStarred = !!state.favorites[q.id];
                    const wb = state.wrongBook[q.id];
                    const ansText = q.type === "judge" ? (q.answer === "T" ? "正确（√）" : "错误（×）") : q.answer;
                    return `
                      <div class="notebook-card">
                        <div class="notebook-card-head">
                          <div class="q-meta-tags">
                            <span class="mono" style="color:var(--text-muted);">#${i + 1}</span>
                            <span class="q-tag accent mono">${typeLabel}</span>
                            <span class="q-tag">${escapeHtml(q.chapterShort)}</span>
                            ${wb ? `<span class="wrong-count-pill mono">错 ${wb.count} 次</span>` : ""}
                          </div>
                          <div style="display:flex;gap:6px;align-items:center;">
                            <button class="star-btn ${isStarred ? "starred" : ""}" data-action="toggle-star" data-qid="${q.id}">
                              ${isStarred ? "★ 已收藏" : "☆ 收藏"}
                            </button>
                            ${
                              isWrong
                                ? `<button class="btn-ghost" style="padding:4px 9px;font-size:11.5px;" data-action="remove-wrong" data-qid="${q.id}">移出错题册</button>`
                                : ""
                            }
                          </div>
                        </div>

                        <div style="font-size:15px;line-height:1.6;color:var(--text-strong);font-weight:500;">${escapeHtml(q.stem)}</div>

                        ${
                          q.type !== "judge"
                            ? `<div class="notebook-options">
                                ${q.options
                                  .map((o) => {
                                    const isAns = q.answer.includes(o.key);
                                    return `<div class="${isAns ? "is-ans" : ""}">${o.key}. ${escapeHtml(o.text)}</div>`;
                                  })
                                  .join("")}
                              </div>`
                            : ""
                        }

                        <div class="explain-box" style="margin-top:2px;padding:10px 12px;">
                          <div class="explain-head mono">
                            <span>标准答案：${ansText}</span>
                            <span>考点速记解析</span>
                          </div>
                          <div class="explain-body" style="font-size:13px;">${escapeHtml(q.explanation || "暂无解析")}</div>
                        </div>
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
        }
      </div>
    `;
  }

  function renderMockExam() {
    if (ui.mock.phase === "setup") {
      return `
        <div class="workspace-grid">
          <div class="panel" style="display:flex;flex-direction:column;gap:16px;">
            <div class="panel-header">
              <span style="color:var(--ch-accent);font-weight:700;">期末模拟考设置</span>
              <span>仅抽单选与判断（不含多选）</span>
            </div>

            <div class="setting-row">
              <div>
                <div style="font-weight:600;">单选题数量</div>
                <div style="font-size:12px;color:var(--text-muted);">题库共 245 道单选题</div>
              </div>
              <input id="mock-single-count" type="number" min="5" max="245" value="${ui.mock.singleCount}"
                class="mono" style="width:88px;padding:6px 10px;border-radius:7px;background:var(--bg-inset);border:1px solid var(--border-strong);text-align:center;" />
            </div>

            <div class="setting-row">
              <div>
                <div style="font-weight:600;">判断题数量（含辨析判断）</div>
                <div style="font-size:12px;color:var(--text-muted);">题库共 65 道判断题</div>
              </div>
              <input id="mock-judge-count" type="number" min="0" max="65" value="${ui.mock.judgeCount}"
                class="mono" style="width:88px;padding:6px 10px;border-radius:7px;background:var(--bg-inset);border:1px solid var(--border-strong);text-align:center;" />
            </div>

            <div class="setting-row" style="border-bottom:none;">
              <div>
                <div style="font-weight:600;">考试倒计时（分钟）</div>
                <div style="font-size:12px;color:var(--text-muted);">交卷后所有错题自动收入错题册，附带精简解析</div>
              </div>
              <input id="mock-duration" type="number" min="5" max="180" value="${ui.mock.durationMin}"
                class="mono" style="width:88px;padding:6px 10px;border-radius:7px;background:var(--bg-inset);border:1px solid var(--border-strong);text-align:center;" />
            </div>

            <div style="display:flex;justify-content:flex-end;padding-top:8px;">
              <button class="btn-primary" data-action="start-mock">开始模拟考试 →</button>
            </div>
          </div>

          <aside class="panel panel-compact">
            <div class="scope-title"><span>最近模考记录</span></div>
            ${
              state.mockHistory.length === 0
                ? `<div style="font-size:12.5px;color:var(--text-muted);padding:16px 0;">暂无模考记录，考完第一场后这里会记录你的成绩趋势。</div>`
                : `<div style="display:flex;flex-direction:column;gap:8px;">
                    ${state.mockHistory
                      .slice(0, 6)
                      .map(
                        (h) => `
                        <div class="metric-cell" style="display:flex;justify-content:space-between;align-items:center;">
                          <div>
                            <div class="mono" style="font-size:13px;font-weight:700;color:${h.score >= 80 ? "var(--sig-ok)" : "var(--ch-accent)"};">${h.score} 分</div>
                            <div class="mono" style="font-size:11px;color:var(--text-muted);">${new Date(h.ts).toLocaleDateString()} · ${h.correct}/${h.total}</div>
                          </div>
                          <span class="mono" style="font-size:11px;color:var(--text-secondary);">错 ${h.wrongCount}</span>
                        </div>
                      `
                      )
                      .join("")}
                  </div>`
            }
          </aside>
        </div>
      `;
    }

    if (ui.mock.phase === "running") {
      const q = ui.mock.questions[ui.mock.cursor];
      const picked = ui.mock.answers[q.id];
      const answeredCount = Object.keys(ui.mock.answers).length;
      return `
        <div class="workspace-grid">
          <div class="panel">
            <div class="panel-header">
              <div class="q-meta-tags">
                <span class="q-tag accent mono">${q.type === "single" ? "单选题" : "判断题"}</span>
                <span class="q-tag">${escapeHtml(q.chapterShort)}</span>
              </div>
              <div class="mono" style="color:var(--ch-accent);font-weight:700;">
                第 ${ui.mock.cursor + 1} / ${ui.mock.questions.length} 题
              </div>
            </div>

            <div class="q-stem">${escapeHtml(q.stem)}</div>

            <div class="options-list">
              ${(ui.mock.optionsMap && ui.mock.optionsMap[q.id] ? ui.mock.optionsMap[q.id] : prepareDisplayOptions(q))
                .map((opt) => {
                  const isSel = picked === opt.origKey;
                  const kLbl = q.type === "judge" ? (opt.origKey === "T" ? "√" : "×") : opt.dispKey;
                  return `
                    <button class="opt-btn ${isSel ? "selected" : ""}" data-action="mock-pick" data-key="${opt.origKey}">
                      <span class="keycap mono">${kLbl}</span>
                      <span class="opt-text">${escapeHtml(opt.text)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>

            <div class="deck-footer">
              <button class="btn-ghost" data-action="mock-nav" data-delta="-1" ${ui.mock.cursor === 0 ? "disabled" : ""}>← 上一题</button>
              <div style="display:flex;gap:8px;">
                ${
                  ui.mock.cursor < ui.mock.questions.length - 1
                    ? `<button class="btn-primary" data-action="mock-nav" data-delta="1">下一题 →</button>`
                    : `<button class="btn-primary" data-action="submit-mock">交卷判分</button>`
                }
              </div>
            </div>
          </div>

          <aside class="sidebar-stack">
            <div class="panel panel-compact">
              <div class="scope-title">
                <span>剩余时间</span>
                <span>已答 ${answeredCount}/${ui.mock.questions.length}</span>
              </div>
              <div id="mock-timer-readout" class="mono" style="font-size:28px;font-weight:800;color:var(--ch-accent);letter-spacing:0.06em;">
                ${formatClock(ui.mock.remainingSec)}
              </div>
              <div class="sheet-grid">
                ${ui.mock.questions
                  .map((mq, i) => {
                    const cls = i === ui.mock.cursor ? "current" : ui.mock.answers[mq.id] ? "answered" : "";
                    return `<button class="sheet-dot mono ${cls}" data-action="mock-jump" data-idx="${i}">${i + 1}</button>`;
                  })
                  .join("")}
              </div>
              <button class="btn-primary" style="width:100%;margin-top:14px;" data-action="submit-mock">提前交卷</button>
            </div>
          </aside>
        </div>
      `;
    }

    const sum = ui.mock.resultSummary;
    const list =
      ui.mock.reviewFilter === "wrong"
        ? ui.mock.questions.filter((q) => ui.mock.answers[q.id] !== q.answer)
        : ui.mock.questions;

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:16px;">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;padding-bottom:14px;border-bottom:1px solid var(--border-subtle);">
          <div>
            <div style="font-size:12px;color:var(--text-secondary);">模拟考成绩</div>
            <div class="mono" style="font-size:32px;font-weight:800;color:${sum.score >= 80 ? "var(--sig-ok)" : "var(--ch-accent)"};">
              ${sum.score} <span style="font-size:14px;color:var(--text-secondary);">分（答对 ${sum.correct}/${sum.total} · 用时 ${formatClock(sum.durationSec)}）</span>
            </div>
            ${
              sum.wrongCount > 0
                ? `<div style="font-size:12.5px;color:#fcd34d;margin-top:4px;">✓ ${sum.wrongCount} 道错题已自动收录进「错题册」</div>`
                : `<div style="font-size:12.5px;color:var(--sig-ok);margin-top:4px;">★ 满分通关！</div>`
            }
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn-ghost" data-action="reset-mock">再考一场</button>
            ${
              sum.wrongCount > 0
                ? `<button class="btn-primary" data-action="switch-mode" data-mode="wrongbook">去错题册复习 →</button>`
                : ""
            }
          </div>
        </div>

        <div class="filter-row">
          <button class="chip-btn ${ui.mock.reviewFilter === "wrong" ? "active" : ""}" data-action="mock-review-filter" data-val="wrong">仅看错题 (${sum.wrongCount})</button>
          <button class="chip-btn ${ui.mock.reviewFilter === "all" ? "active" : ""}" data-action="mock-review-filter" data-val="all">查看全部 (${sum.total})</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:12px;">
          ${list
            .map((q, idx) => {
              const userAns = ui.mock.answers[q.id];
              const ok = userAns === q.answer;
              const fmt = (k) => (q.type === "judge" ? (k === "T" ? "正确(√)" : k === "F" ? "错误(×)" : "未答") : k || "未答");
              return `
                <div style="background:var(--bg-inset);border:1px solid ${ok ? "var(--border-subtle)" : "rgba(239,68,68,0.45)"};border-radius:10px;padding:14px;">
                  <div class="mono" style="font-size:11.5px;color:${ok ? "var(--sig-ok)" : "var(--sig-err)"};margin-bottom:6px;">
                    #${idx + 1} · ${q.chapterShort} · 你的答案：${fmt(userAns)} · 标准答案：${fmt(q.answer)}
                  </div>
                  <div style="font-size:14.5px;line-height:1.6;margin-bottom:8px;">${escapeHtml(q.stem)}</div>
                  ${
                    q.type === "single"
                      ? `<div style="display:grid;gap:4px;font-size:13px;color:var(--text-secondary);">
                          ${q.options
                            .map(
                              (o) =>
                                `<div style="color:${o.key === q.answer ? "var(--sig-ok)" : o.key === userAns ? "var(--sig-err)" : "inherit"};">${o.key}. ${escapeHtml(o.text)}</div>`
                            )
                            .join("")}
                        </div>`
                      : ""
                  }
                  ${
                    q.explanation
                      ? `<div class="explain-box ${ok ? "" : "err-tone"}" style="margin-top:10px;padding:9px 12px;">
                          <div class="explain-head mono"><span>考点解析</span></div>
                          <div class="explain-body" style="font-size:12.5px;">${escapeHtml(q.explanation)}</div>
                        </div>`
                      : ""
                  }
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  function renderReciteView() {
    const chQsAll = getChannelQuestions();
    const qLower = (ui.reciteQuery || "").trim().toLowerCase();
    let list = chQsAll;

    if (ui.reciteChapter !== "all") {
      list = list.filter((q) => q.chapterId === ui.reciteChapter);
    }
    if (ui.channel === "exam" && ui.reciteType !== "all") {
      list = list.filter((q) => q.type === ui.reciteType);
    }
    if (qLower) {
      list = list.filter(
        (q) =>
          q.stem.toLowerCase().includes(qLower) ||
          (q.explanation && q.explanation.toLowerCase().includes(qLower)) ||
          q.options.some((o) => o.text.toLowerCase().includes(qLower))
      );
    }

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:14px;">
        <div class="panel-header">
          <div class="q-meta-tags">
            <button class="btn-ghost" style="padding:3px 9px;font-size:11.5px;" data-action="go-home">← 主页</button>
            <span style="color:var(--ch-accent);font-weight:700;">背题模式（共 ${list.length} 题）</span>
          </div>
          <button class="btn-ghost" style="padding:5px 11px;font-size:12px;" data-action="toggle-recite-hide">
            ${ui.reciteHideAnswer ? "显示全部答案" : "遮住答案自测"}
          </button>
        </div>

        <!-- Chapter & Type Filter + Search -->
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div class="filter-row">
            <button class="chip-btn ${ui.reciteChapter === "all" ? "active" : ""}" data-action="set-recite-chapter" data-val="all">全部 (${chQsAll.length})</button>
            ${BANK.chapters
              .map((ch) => {
                const cnt = chQsAll.filter((q) => q.chapterId === ch.id).length;
                return `<button class="chip-btn ${ui.reciteChapter === ch.id ? "active" : ""}" data-action="set-recite-chapter" data-val="${ch.id}">${ch.short} (${cnt})</button>`;
              })
              .join("")}
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
            ${
              ui.channel === "exam"
                ? `<div class="filter-row">
                    ${["all:全部题型", "single:单选", "judge:判断"]
                      .map((item) => {
                        const [val, lbl] = item.split(":");
                        return `<button class="chip-btn ${ui.reciteType === val ? "active" : ""}" data-action="set-recite-type" data-val="${val}">${lbl}</button>`;
                      })
                      .join("")}
                  </div>`
                : `<div></div>`
            }
            <input id="recite-search-input" type="search" value="${escapeHtml(ui.reciteQuery)}" placeholder="搜索题干或考点关键词..."
              style="flex:1;min-width:180px;max-width:300px;padding:6px 11px;border-radius:7px;background:var(--bg-inset);border:1px solid var(--border-strong);font-size:12.5px;outline:none;" />
          </div>
        </div>

        ${
          list.length === 0
            ? `<div class="empty-state" style="padding:28px;">没有找到匹配的题目。</div>`
            : `<div class="notebook-list">
                ${list
                  .map((q, i) => {
                    const typeLabel = q.type === "single" ? "单选" : q.type === "multi" ? "多选" : "判断";
                    const isStarred = !!state.favorites[q.id];
                    const showAns = !ui.reciteHideAnswer || ui.reciteRevealed.has(q.id);
                    const ansText = q.type === "judge" ? (q.answer === "T" ? "正确（√）" : "错误（×）") : q.answer;
                    return `
                      <div class="notebook-card">
                        <div class="notebook-card-head">
                          <div class="q-meta-tags">
                            <span style="color:var(--text-muted);">#${i + 1}</span>
                            <span class="q-tag accent">${typeLabel}</span>
                            <span class="q-tag">${escapeHtml(q.chapterShort)}</span>
                          </div>
                          <div style="display:flex;gap:6px;align-items:center;">
                            ${
                              ui.reciteHideAnswer
                                ? `<button class="btn-ghost" style="padding:4px 9px;font-size:11.5px;" data-action="toggle-recite-reveal" data-qid="${q.id}">
                                    ${showAns ? "隐藏答案" : "看答案"}
                                  </button>`
                                : ""
                            }
                            <button class="star-btn ${isStarred ? "starred" : ""}" data-action="toggle-star" data-qid="${q.id}">
                              ${isStarred ? "★ 已收藏" : "☆ 收藏"}
                            </button>
                          </div>
                        </div>

                        <div style="font-size:15px;line-height:1.62;color:var(--text-strong);font-weight:500;">${escapeHtml(q.stem)}</div>

                        ${
                          q.type !== "judge"
                            ? `<div class="notebook-options">
                                ${q.options
                                  .map((o) => {
                                    const isAns = showAns && q.answer.includes(o.key);
                                    return `<div class="${isAns ? "is-ans" : ""}">${o.key}. ${escapeHtml(o.text)}</div>`;
                                  })
                                  .join("")}
                              </div>`
                            : ""
                        }

                        ${
                          showAns
                            ? `<div class="explain-box" style="margin-top:2px;padding:10px 12px;">
                                <div class="explain-head">
                                  <span>答案：${ansText}</span>
                                  <span>考点解析</span>
                                </div>
                                <div class="explain-body" style="font-size:13px;">${escapeHtml(q.explanation || "暂无解析")}</div>
                              </div>`
                            : ""
                        }
                      </div>
                    `;
                  })
                  .join("")}
              </div>`
        }
      </div>
    `;
  }

  function renderHomeDashboard(stats) {
    const isExam = ui.channel === "exam";
    const lastKey = state.lastActiveSession && state.lastActiveSession[ui.channel];
    const lastSnap = lastKey && state.sessions && state.sessions[lastKey];
    const canResumeLast =
      lastSnap && Array.isArray(lastSnap.queueIds) && lastSnap.cursor < lastSnap.queueIds.length;
    const mixedSnap = state.sessions && state.sessions[`${ui.channel}:mixed`];
    const hasMixedResume =
      mixedSnap && Array.isArray(mixedSnap.queueIds) && mixedSnap.cursor < mixedSnap.queueIds.length;

    return `
      <div class="home-stack">
        ${
          canResumeLast
            ? `<div class="resume-strip">
                <div>
                  <div style="font-size:13.5px;font-weight:700;color:var(--text-strong);">
                    上次进度：${escapeHtml(lastSnap.label || "刷题")}（第 ${lastSnap.cursor + 1} / ${lastSnap.queueIds.length} 题）
                  </div>
                  <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">已自动保存，点击直接接着上次继续做</div>
                </div>
                <button class="btn-primary" data-action="resume-last" data-key="${escapeHtml(lastKey)}">继续上次刷题 →</button>
              </div>`
            : ""
        }

        <!-- Clean All-Mixed Hero -->
        <section class="home-hero">
          <div>
            <h1 class="home-hero-title">
              ${isExam ? "全部混合刷题" : "多选混合刷题"}
            </h1>
            <p class="home-hero-desc">
              已刷 ${stats.studied}/${stats.total} 题 · 总正确率 ${stats.accuracy}% · 今日 ${stats.todayCount} 题${isExam && stats.bestMockScore !== null ? ` · 模考最高 ${stats.bestMockScore} 分` : ""}
            </p>
          </div>
          <div class="home-hero-actions">
            <button class="btn-primary" data-action="start-mixed-unseen">
              ${hasMixedResume ? `继续混合刷题 (${mixedSnap.cursor + 1}/${mixedSnap.queueIds.length}) →` : "开始混合刷题 →"}
            </button>
            <button class="btn-ghost" data-action="start-mixed-random">
              重新随机打乱
            </button>
            <button class="btn-ghost" data-action="switch-mode" data-mode="recite">
              直接背题（带答案）
            </button>
          </div>
        </section>

        <!-- Clean 3 Quick Cards -->
        <div class="home-quick-row cols-3">
          <button class="quick-card" style="border-color:rgba(239,68,68,0.32);" data-action="switch-mode" data-mode="wrongbook">
            <div>
              <div style="font-size:15px;font-weight:700;color:var(--text-strong);">错题册（${stats.wrongBookCount} 题）</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">看解析背题 · 打乱重刷</div>
            </div>
            <span style="color:var(--sig-err);font-size:16px;">→</span>
          </button>

          <button class="quick-card" data-action="switch-mode" data-mode="favorites">
            <div>
              <div style="font-size:15px;font-weight:700;color:var(--text-strong);">收藏夹（${stats.favCount} 题）</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">重点题速览与巩固</div>
            </div>
            <span style="color:#d97706;font-size:16px;">→</span>
          </button>

          ${
            isExam
              ? `<button class="quick-card" data-action="switch-mode" data-mode="mock">
                  <div>
                    <div style="font-size:15px;font-weight:700;color:var(--text-strong);">期末模拟考</div>
                    <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">限时测验 · 错题自动入册</div>
                  </div>
                  <span style="color:var(--ch-accent);font-size:16px;">→</span>
                </button>`
              : `<button class="quick-card" data-action="switch-channel" data-channel="exam">
                  <div>
                    <div style="font-size:15px;font-weight:700;color:var(--text-strong);">返回期末必考区</div>
                    <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">单选 + 判断共 310 题</div>
                  </div>
                  <span style="color:#d97706;font-size:16px;">→</span>
                </button>`
          }
        </div>

        <!-- Chapter Selection -->
        <section>
          <div class="home-section-head">
            <span style="font-size:13px;color:var(--text-secondary);font-weight:700;">按章节刷题</span>
          </div>
          ${renderChaptersOverview()}
        </section>
      </div>
    `;
  }

  function renderSettingsModal() {
    if (!ui.showSettings) return "";
    const s = state.settings;
    return `
      <div class="modal-backdrop" data-action="close-settings-backdrop">
        <div class="modal-card">
          <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;border-bottom:1px solid var(--border-subtle);">
            <strong>设置与备份</strong>
            <button class="icon-btn" data-action="close-settings">✕</button>
          </div>

          <div class="setting-row">
            <div>
              <div style="font-weight:600;">界面颜色主题</div>
              <div style="font-size:12px;color:var(--text-muted);">支持黑色深色模式与白色浅色模式切换</div>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="chip-btn ${(s.theme || "dark") === "dark" ? "active" : ""}" data-action="set-theme" data-val="dark">黑色</button>
              <button class="chip-btn ${s.theme === "light" ? "active" : ""}" data-action="set-theme" data-val="light">白色</button>
            </div>
          </div>

          <div class="setting-row">
            <div>
              <div style="font-weight:600;">答对自动切下一题</div>
              <div style="font-size:12px;color:var(--text-muted);">答对后短暂停留即切题（答错始终停留看解析）</div>
            </div>
            <input type="checkbox" ${s.autoNextOnCorrect ? "checked" : ""} data-action="toggle-autonext" style="width:18px;height:18px;cursor:pointer;" />
          </div>

          <div class="setting-row">
            <div>
              <div style="font-weight:600;">随机打乱选项顺序</div>
              <div style="font-size:12px;color:var(--text-muted);">防止死记 ABCD 位置，真正记住知识点</div>
            </div>
            <input type="checkbox" ${s.shuffleOptions ? "checked" : ""} data-action="toggle-shuffle" style="width:18px;height:18px;cursor:pointer;" />
          </div>

          <div class="setting-row">
            <div>
              <div style="font-weight:600;">错题重刷答对后自动移出错题册</div>
              <div style="font-size:12px;color:var(--text-muted);">关闭时可手动点击「已掌握 · 移出错题册」</div>
            </div>
            <input type="checkbox" ${s.autoRemoveWrongOnCorrect ? "checked" : ""} data-action="toggle-autoremove-wrong" style="width:18px;height:18px;cursor:pointer;" />
          </div>

          <div style="padding-top:14px;display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn-ghost" data-action="export-json">导出进度 JSON</button>
              <label class="btn-ghost" style="cursor:pointer;">
                导入进度 JSON
                <input type="file" accept=".json" id="import-json-input" style="display:none;" />
              </label>
            </div>
            <button class="btn-ghost" style="color:var(--sig-err);border-color:rgba(239,68,68,0.4);" data-action="reset-channel">
              清空当前信道
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function render() {
    document.body.dataset.channel = ui.channel;
    document.body.dataset.theme = state.settings.theme || "dark";
    const stats = STORE.getChannelStats(state, ui.channel, getChannelQuestions());

    let mainBody = "";
    if (ui.mode === "home") {
      mainBody = renderHomeDashboard(stats);
    } else if (ui.mode === "recite") {
      mainBody = renderReciteView();
    } else if (ui.mode === "wrongbook") {
      mainBody = renderNotebookView("wrongbook");
    } else if (ui.mode === "favorites") {
      mainBody = renderNotebookView("favorites");
    } else if (ui.mode === "mock" && ui.channel === "exam") {
      mainBody = renderMockExam();
    } else {
      mainBody = `<div class="workspace-grid">${renderQuestionDeck()}${renderSidebar(stats, currentQuestion())}</div>`;
    }

    document.getElementById("app").innerHTML = `
      <div class="app-shell">
        ${renderHeader()}
        ${renderModeStrip(stats)}
        ${mainBody}
      </div>
      ${renderSettingsModal()}
    `;

    const importEl = document.getElementById("import-json-input");
    if (importEl) {
      importEl.addEventListener("change", handleImportJson);
    }
    const reciteSearchEl = document.getElementById("recite-search-input");
    if (reciteSearchEl) {
      reciteSearchEl.addEventListener("input", (e) => {
        const pos = e.target.selectionStart;
        ui.reciteQuery = e.target.value;
        render();
        const nextEl = document.getElementById("recite-search-input");
        if (nextEl) {
          nextEl.focus();
          if (typeof pos === "number") nextEl.setSelectionRange(pos, pos);
        }
      });
    }
  }

  function handleExportJson() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mayuan-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("学习进度 JSON 已导出");
  }

  function handleImportJson(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed.progress || !parsed.progress.exam) throw new Error("Invalid format");
        state = { ...STORE.defaultState(), ...parsed };
        STORE.saveState(state);
        ui.showSettings = false;
        showToast("备份导入成功！");
        render();
      } catch (err) {
        showToast("导入失败：JSON 格式无效");
      }
    };
    reader.readAsText(file);
  }

  // ---------------- EVENT DELEGATION ----------------
  document.addEventListener("click", (e) => {
    const target = e.target.closest("[data-action]");
    if (!target) return;
    const act = target.dataset.action;

    if (act === "close-settings-backdrop" && e.target !== target) return;

    switch (act) {
      case "switch-channel": {
        const ch = target.dataset.channel;
        if (ch === ui.channel) return;
        stopMockTimer();
        ui.channel = ch;
        ui.mode = "home";
        ui.wrongFilterChapter = "all";
        ui.reciteChapter = "all";
        ui.reciteType = "all";
        ui.reciteQuery = "";
        render();
        break;
      }
      case "go-home":
        stopMockTimer();
        ui.mode = "home";
        render();
        break;
      case "resume-last": {
        const key = target.dataset.key;
        if (key && restoreSessionSnapshot(key)) {
          ui.mode = ui.session.source === "chapter" ? "chapters" : "mixed";
          render();
        }
        break;
      }
      case "restart-session": {
        if (!confirm("确认重新开始本轮刷题吗？（你的历史正确率、错题册和收藏夹都会完整保留）")) break;
        if (ui.session.source === "mixed") startMixedSession(true, true);
        else if (ui.session.source === "random") startMixedSession(false, true);
        else if (ui.session.source === "chapter") startChapterSession(ui.session.chapterId, "normal", true);
        else if (ui.session.source === "wrongbook" || ui.session.source === "favorites") startNotebookDrill(ui.session.source);
        showToast("已重新打乱开始本轮");
        render();
        break;
      }
      case "start-mixed-unseen":
        ui.mode = "mixed";
        startMixedSession(true, false);
        render();
        break;
      case "start-mixed-random":
        ui.mode = "mixed";
        startMixedSession(false, true);
        render();
        break;
      case "switch-mode": {
        const m = target.dataset.mode;
        if (m !== "mock") stopMockTimer();
        ui.mode = m;
        if (m === "mixed") startMixedSession(true);
        else if (m === "mock") ui.mock.phase = "setup";
        render();
        break;
      }
      case "open-settings":
        ui.showSettings = true;
        render();
        break;
      case "close-settings":
      case "close-settings-backdrop":
        ui.showSettings = false;
        render();
        break;
      case "set-theme":
        state.settings.theme = target.dataset.val === "light" ? "light" : "dark";
        STORE.saveState(state);
        render();
        break;
      case "toggle-autonext":
        state.settings.autoNextOnCorrect = target.checked;
        STORE.saveState(state);
        break;
      case "toggle-shuffle":
        state.settings.shuffleOptions = target.checked;
        STORE.saveState(state);
        if (!ui.session.submitted && currentQuestion()) {
          ui.session.displayOptions = prepareDisplayOptions(currentQuestion());
          ui.session.optionsCache[ui.session.cursor] = ui.session.displayOptions;
        }
        render();
        break;
      case "toggle-autoremove-wrong":
        state.settings.autoRemoveWrongOnCorrect = target.checked;
        STORE.saveState(state);
        break;
      case "export-json":
        handleExportJson();
        break;
      case "reset-channel":
        if (confirm(`确认清空当前「${ui.channel === "exam" ? "CH.01 期末主信道" : "CH.02 多选沙盒"}」的全部刷题进度吗？`)) {
          state.progress[ui.channel] = {};
          STORE.saveState(state);
          ui.showSettings = false;
          ui.mode = "home";
          showToast("当前信道进度已清空");
          render();
        }
        break;
      case "toggle-star": {
        const qid = target.dataset.qid;
        if (!qid) break;
        const starred = STORE.toggleFavorite(state, qid);
        showToast(starred ? "★ 已加入收藏夹" : "已取消收藏");
        render();
        break;
      }
      case "remove-wrong": {
        const qid = target.dataset.qid;
        if (!qid) break;
        STORE.removeFromWrongBook(state, qid);
        showToast("已从错题册移出");
        render();
        break;
      }
      case "set-recite-chapter":
        ui.reciteChapter = target.dataset.val;
        render();
        break;
      case "set-recite-type":
        ui.reciteType = target.dataset.val;
        render();
        break;
      case "toggle-recite-hide":
        ui.reciteHideAnswer = !ui.reciteHideAnswer;
        ui.reciteRevealed = new Set();
        render();
        break;
      case "toggle-recite-reveal": {
        const qid = target.dataset.qid;
        if (ui.reciteRevealed.has(qid)) ui.reciteRevealed.delete(qid);
        else ui.reciteRevealed.add(qid);
        render();
        break;
      }
      case "set-wrong-chapter":
        ui.wrongFilterChapter = target.dataset.val;
        render();
        break;
      case "set-wrong-sort":
        ui.wrongSort = target.dataset.val;
        render();
        break;
      case "drill-notebook":
        startNotebookDrill(target.dataset.kind);
        break;
      case "pick-option":
        handleOptionClick(target.dataset.key);
        break;
      case "submit-multi":
        evaluateCurrentAnswer();
        break;
      case "next-q":
        moveQuestion(1);
        break;
      case "prev-q":
        moveQuestion(-1);
        break;
      case "set-filter-type":
        ui.session.filterType = target.dataset.val;
        render();
        break;
      case "set-filter-status":
        ui.session.filterStatus = target.dataset.val;
        render();
        break;
      case "open-chapter":
        ui.mode = "chapters";
        startChapterSession(target.dataset.chapter || null, target.dataset.kind || "normal", false);
        render();
        break;
      case "start-mock": {
        const sc = document.getElementById("mock-single-count");
        const jc = document.getElementById("mock-judge-count");
        const dm = document.getElementById("mock-duration");
        if (sc) ui.mock.singleCount = Number(sc.value);
        if (jc) ui.mock.judgeCount = Number(jc.value);
        if (dm) ui.mock.durationMin = Number(dm.value);
        startMockExam();
        break;
      }
      case "mock-pick": {
        const mq = ui.mock.questions[ui.mock.cursor];
        ui.mock.answers[mq.id] = target.dataset.key;
        render();
        break;
      }
      case "mock-nav": {
        const next = ui.mock.cursor + Number(target.dataset.delta);
        if (next >= 0 && next < ui.mock.questions.length) {
          ui.mock.cursor = next;
          render();
        }
        break;
      }
      case "mock-jump":
        ui.mock.cursor = Number(target.dataset.idx);
        render();
        break;
      case "submit-mock":
        if (confirm("确认现在交卷并判分吗？未答题目将按错题收录进错题册。")) {
          submitMockExam(false);
        }
        break;
      case "reset-mock":
        ui.mock.phase = "setup";
        render();
        break;
      case "mock-review-filter":
        ui.mock.reviewFilter = target.dataset.val;
        render();
        break;
    }
  });

  render();
})();
