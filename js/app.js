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

    // Active study session
    session: {
      source: "mixed", // 'mixed' | 'random' | 'chapter' | 'wrongbook' | 'favorites'
      chapterId: null,
      filterType: "all",   // 'all' | 'single' | 'judge'
      filterStatus: "all", // 'all' | 'unseen' | 'wrong'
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

  function initSessionQueue(source, queue, extra = {}) {
    clearAutoNext();
    const firstOpts = prepareDisplayOptions(queue[0]);
    ui.session = {
      ...ui.session,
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
  }

  function startMixedSession(prioritizeUnseen = true) {
    const qs = STORE.buildMixedQueue(state, ui.channel, getChannelQuestions(), prioritizeUnseen);
    initSessionQueue(prioritizeUnseen ? "mixed" : "random", qs);
  }

  function startChapterSession(chapterId) {
    const store = state.progress[ui.channel];
    let qs = getChannelQuestions().filter((q) => !chapterId || q.chapterId === chapterId);

    if (ui.channel === "exam" && ui.session.filterType !== "all") {
      qs = qs.filter((q) => q.type === ui.session.filterType);
    }
    if (ui.session.filterStatus === "unseen") {
      qs = qs.filter((q) => !store[q.id]);
    } else if (ui.session.filterStatus === "wrong") {
      qs = qs.filter((q) => state.wrongBook[q.id]);
    }

    initSessionQueue("chapter", qs, { chapterId });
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
    ui.mode = "mixed";
    initSessionQueue(kind, shuffleArray(list));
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
          <span class="brand-title mono">OBSIDIAN // 马原刷题</span>
        </div>

        <div class="channel-switch" role="tablist">
          <button class="channel-btn ${ui.channel === "exam" ? "active-exam" : ""}" data-action="switch-channel" data-channel="exam">
            <span class="mono">CH.01</span> 期末主信道（单+判）
          </button>
          <button class="channel-btn ${ui.channel === "multi" ? "active-multi" : ""}" data-action="switch-channel" data-channel="multi">
            <span class="mono">CH.02</span> 多选沙盒（不考）
          </button>
        </div>

        <div class="bar-actions">
          <button class="icon-btn mono" data-action="open-settings">⚙ 设置 / 备份</button>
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
              <div><strong class="mono">ISOLATED SANDBOX // NON-EXAM</strong> · 独立多选题模块（共 ${MULTI_QUESTIONS.length} 题），进度、错题册与收藏夹完全隔离，不污染期末主考区。</div>
              <span class="mono" style="color:#38bdf8;">CH.02 ACTIVE</span>
            </div>`
          : ""
      }
      <div class="mode-strip">
        <div class="mode-tabs">
          <button class="mode-tab ${ui.mode === "home" ? "active" : ""}" data-action="switch-mode" data-mode="home">
            <span>主页总览</span>
          </button>
          <button class="mode-tab ${ui.mode === "mixed" && ui.session.source !== "wrongbook" && ui.session.source !== "favorites" ? "active" : ""}" data-action="switch-mode" data-mode="mixed">
            <span>全部混合刷题</span>
            <span class="badge-count mono">未做 ${stats.unseen}</span>
          </button>
          <button class="mode-tab ${ui.mode === "wrongbook" || (ui.mode === "mixed" && ui.session.source === "wrongbook") ? "active" : ""}" data-action="switch-mode" data-mode="wrongbook">
            <span>错题册</span>
            <span class="badge-count mono">${stats.wrongBookCount}</span>
          </button>
          <button class="mode-tab ${ui.mode === "favorites" || (ui.mode === "mixed" && ui.session.source === "favorites") ? "active" : ""}" data-action="switch-mode" data-mode="favorites">
            <span>收藏夹</span>
            <span class="badge-count mono">${stats.favCount}</span>
          </button>
          ${
            isExam
              ? `<button class="mode-tab ${ui.mode === "mock" ? "active" : ""}" data-action="switch-mode" data-mode="mock">
                  <span>考前模拟考</span>
                  <span class="badge-count mono">单+判</span>
                </button>`
              : ""
          }
        </div>
        <div class="mono" style="font-size:12px;color:var(--text-secondary);">
          ${isExam ? "期末考库" : "多选沙盒"}：已刷 <strong style="color:#fff;">${stats.studied}</strong> / ${stats.total} 题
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
          <div class="scope-title mono">
            <span>STUDY TELEMETRY</span>
            <span style="color:var(--ch-accent);">${progressPct}%</span>
          </div>
          <div class="progress-track" style="height:7px;margin-bottom:12px;">
            <div class="progress-fill" style="width:${progressPct}%"></div>
          </div>
          <div class="metric-grid">
            <div class="metric-cell">
              <div class="metric-label mono">总正确率</div>
              <div class="metric-value ok mono">${stats.accuracy}%</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label mono">今日已刷</div>
              <div class="metric-value accent mono">${stats.todayCount}</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label mono">错题册</div>
              <div class="metric-value mono" style="color:var(--sig-err);">${stats.wrongBookCount}</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label mono">收藏夹</div>
              <div class="metric-value mono" style="color:#fbbf24;">${stats.favCount}</div>
            </div>
          </div>
        </div>

        ${
          q
            ? `<div class="panel panel-compact">
                <div class="scope-title mono">
                  <span>THIS QUESTION</span>
                  <span style="color:${acc.pct === null ? "var(--text-muted)" : acc.pct >= 80 ? "var(--sig-ok)" : acc.pct >= 50 ? "#fbbf24" : "var(--sig-err)"};font-weight:700;">
                    ${acc.pct === null ? "首次作答" : `本题正确率 ${acc.pct}%`}
                  </span>
                </div>
                ${
                  acc.pct !== null
                    ? `<div class="progress-track" style="height:6px;margin-bottom:9px;">
                        <div class="progress-fill" style="width:${acc.pct}%;background:${acc.pct >= 80 ? "var(--sig-ok)" : acc.pct >= 50 ? "#f59e0b" : "var(--sig-err)"};"></div>
                      </div>`
                    : ""
                }
                <div class="mono" style="font-size:12px;color:var(--text-secondary);display:flex;justify-content:space-between;">
                  <span>历史答对 <strong style="color:var(--sig-ok);">${acc.correct}</strong> 次</span>
                  <span>历史答错 <strong style="color:var(--sig-err);">${acc.wrong}</strong> 次</span>
                </div>
              </div>`
            : ""
        }

        <div class="panel panel-compact">
          <div class="scope-title mono"><span>KEYBOARD DECK</span></div>
          <div class="shortcut-hint">
            <div><kbd>1</kbd>-<kbd>5</kbd> 或 <kbd>A</kbd>-<kbd>E</kbd> 选择选项</div>
            <div><kbd>T</kbd>/<kbd>F</kbd> 判断对错 · <kbd>Enter</kbd>/<kbd>Space</kbd> 确认/下一题</div>
            <div><kbd>←</kbd>/<kbd>→</kbd> 切题 · <kbd>S</kbd> 收藏/取消</div>
          </div>
        </div>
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
            <button class="btn-ghost" style="padding:3px 9px;font-size:11.5px;" data-action="go-home">← 返回主页</button>
            <span class="q-tag accent mono">${typeLabel}</span>
            <span class="q-tag">${escapeHtml(q.chapterTitle)}</span>
            <span class="q-acc-pill mono ${acc.tone}">
              ${acc.pct === null ? "本题：新题" : `本题正确率 ${acc.pct}% (${acc.correct}/${acc.attempts})`}
            </span>
            ${sourceBadge ? `<span class="q-tag">${sourceBadge}</span>` : ""}
            ${ui.session.submitted ? `<span class="locked-pill mono">已作答 · 锁定</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <button class="star-btn ${isStarred ? "starred" : ""}" data-action="toggle-star" data-qid="${q.id}" title="快捷键 S">
              ${isStarred ? "★ 已收藏" : "☆ 收藏"}
            </button>
            <div class="mono" style="color:var(--ch-accent);font-weight:700;">
              ${ui.session.cursor + 1} / ${ui.session.queue.length}
            </div>
          </div>
        </div>

        <div class="q-stem">${escapeHtml(q.stem)}</div>
        ${q.metaNote ? `<div class="q-meta-note">⚠ ${escapeHtml(q.metaNote)}</div>` : ""}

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
                <div class="explain-head mono">
                  <span>EXPLANATION // 考点速记解析</span>
                  <span>标准答案：${answerDisplay}</span>
                </div>
                <div class="explain-body">${escapeHtml(q.explanation)}</div>
              </div>`
            : ""
        }

        <div class="deck-footer">
          ${
            !ui.session.submitted
              ? q.type === "multi"
                ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                     ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                     <span class="mono" style="font-size:12px;color:var(--text-muted);">已选 ${ui.session.selected.size} 项</span>
                   </div>
                   <button class="btn-primary" data-action="submit-multi" ${ui.session.selected.size === 0 ? "disabled" : ""}>核对多选答案 [Enter]</button>`
                : `<div class="mono" style="font-size:12px;color:var(--text-muted);">点击选项或按键盘快捷键极速作答</div>
                   <div style="display:flex;gap:8px;">
                     ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                     <button class="btn-ghost" data-action="next-q">跳过 →</button>
                   </div>`
              : `<div class="signal-readout mono ${ui.session.isCorrect ? "ok" : "err"}">
                  ${
                    ui.session.isCorrect
                      ? `● 回答正确`
                      : `▲ 回答错误 · 正确答案：${answerDisplay}（已收录错题册）`
                  }
                </div>
                <div class="tune-group">
                  ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                  ${
                    ui.session.isCorrect && inWrongBook
                      ? `<button class="btn-ghost active-ok" data-action="remove-wrong" data-qid="${q.id}">已掌握 · 移出错题册</button>`
                      : ""
                  }
                  <button class="btn-primary" data-action="next-q">下一题 [Enter] →</button>
                </div>`
          }
        </div>
      </div>
    `;
  }

  function filterChannelQuestions(qs) {
    const store = state.progress[ui.channel];
    let out = qs;
    if (ui.channel === "exam" && ui.session.filterType !== "all") {
      out = out.filter((q) => q.type === ui.session.filterType);
    }
    if (ui.session.filterStatus === "unseen") {
      out = out.filter((q) => !store[q.id]);
    } else if (ui.session.filterStatus === "wrong") {
      out = out.filter((q) => state.wrongBook[q.id]);
    }
    return out;
  }

  function renderChaptersOverview() {
    const chQsAll = getChannelQuestions();
    const store = state.progress[ui.channel];
    const filteredAll = filterChannelQuestions(chQsAll);
    const isFiltered =
      (ui.channel === "exam" && ui.session.filterType !== "all") ||
      ui.session.filterStatus !== "all";

    const statusCounts = {
      all: (ui.channel === "exam" && ui.session.filterType !== "all"
        ? chQsAll.filter((q) => q.type === ui.session.filterType)
        : chQsAll
      ).length,
      unseen: (ui.channel === "exam" && ui.session.filterType !== "all"
        ? chQsAll.filter((q) => q.type === ui.session.filterType)
        : chQsAll
      ).filter((q) => !store[q.id]).length,
      wrong: (ui.channel === "exam" && ui.session.filterType !== "all"
        ? chQsAll.filter((q) => q.type === ui.session.filterType)
        : chQsAll
      ).filter((q) => state.wrongBook[q.id]).length,
    };

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:14px;">
        <div class="panel-header" style="gap:10px;">
          <div class="filter-row">
            <span class="mono" style="margin-right:2px;">题型：</span>
            ${
              ui.channel === "exam"
                ? ["all:全部", "single:单选", "judge:判断"]
                    .map((item) => {
                      const [val, lbl] = item.split(":");
                      return `<button class="chip-btn ${ui.session.filterType === val ? "active" : ""}" data-action="set-filter-type" data-val="${val}">${lbl}</button>`;
                    })
                    .join("")
                : `<span class="q-tag accent">仅多选</span>`
            }
          </div>
          <div class="filter-row">
            <span class="mono" style="margin-right:2px;">范围：</span>
            ${[
              ["all", `全部 (${statusCounts.all})`],
              ["unseen", `未做 (${statusCounts.unseen})`],
              ["wrong", `错题册 (${statusCounts.wrong})`],
            ]
              .map(
                ([val, lbl]) =>
                  `<button class="chip-btn ${ui.session.filterStatus === val ? "active" : ""}" data-action="set-filter-status" data-val="${val}">${lbl}</button>`
              )
              .join("")}
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;background:var(--bg-inset);border:1px solid var(--border-subtle);border-radius:9px;padding:10px 14px;">
          <div class="mono" style="font-size:12px;color:var(--text-secondary);">
            ${
              isFiltered
                ? `当前筛选命中 <strong style="color:var(--ch-accent);font-size:13.5px;">${filteredAll.length}</strong> 题 · 点下方对应章节开刷，或直接刷全部命中题`
                : `共 ${chQsAll.length} 题 · 点击任意章节开始刷题`
            }
          </div>
          <button class="btn-primary" style="padding:7px 13px;font-size:12px;" data-action="open-chapter" data-chapter="" ${filteredAll.length === 0 ? "disabled" : ""}>
            ${isFiltered ? `直接刷筛选出的 ${filteredAll.length} 题 →` : `按顺序刷全部 ${filteredAll.length} 题 →`}
          </button>
        </div>

        <div class="chapter-grid">
          ${BANK.chapters
            .map((ch) => {
              const qs = chQsAll.filter((q) => q.chapterId === ch.id);
              const matched = filterChannelQuestions(qs);
              const studied = qs.filter((q) => store[q.id]).length;
              const wrong = qs.filter((q) => state.wrongBook[q.id]).length;
              const pct = qs.length ? Math.round((studied / qs.length) * 100) : 0;
              return `
                <button class="chapter-card" data-action="open-chapter" data-chapter="${ch.id}" ${matched.length === 0 ? "disabled" : ""}>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <span class="mono" style="font-size:12px;color:var(--ch-accent);font-weight:700;">${ch.short}</span>
                    <span class="chapter-match-pill mono ${matched.length === 0 ? "zero" : ""}">
                      ${matched.length === 0 ? "0 题" : isFiltered ? `命中 ${matched.length} 题` : `${qs.length} 题`}
                    </span>
                  </div>
                  <div style="font-size:13.5px;font-weight:600;color:#fff;line-height:1.4;">${escapeHtml(ch.title.replace(/^[^·]+·\s*/, ""))}</div>
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                  <div class="mono" style="font-size:11px;color:var(--text-secondary);display:flex;justify-content:space-between;">
                    <span>已刷 ${studied}/${qs.length}</span>
                    <span>错题 ${wrong}</span>
                  </div>
                </button>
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
    const title = isWrong ? "错题册模块 // 之前做过的错题汇总" : "收藏夹 // 重点题目收藏";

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

                        <div style="font-size:15px;line-height:1.6;color:#f9fafb;font-weight:500;">${escapeHtml(q.stem)}</div>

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
              <span class="mono" style="color:var(--ch-accent);font-weight:700;">MOCK EXAM // 期末全真模拟配置</span>
              <span class="mono">仅抽 CH.01 单选 + 判断（不含多选）</span>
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
            <div class="scope-title mono"><span>RECENT MOCK SCORES</span></div>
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
              <div class="scope-title mono">
                <span>EXAM TIMER</span>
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
            <div class="mono" style="font-size:12px;color:var(--text-secondary);">MOCK EXAM REPORT</div>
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

  function renderHomeDashboard(stats) {
    const isExam = ui.channel === "exam";
    const progressPct = stats.total ? Math.round((stats.studied / stats.total) * 100) : 0;

    return `
      <div class="home-stack">
        <!-- All-Mixed Hero Card -->
        <section class="home-hero">
          <div class="home-hero-grid">
            <div>
              <div class="mono" style="font-size:11.5px;color:var(--ch-accent);letter-spacing:0.08em;">
                ${isExam ? "CH.01 // 全库打乱混合 · 单选 + 判断（310 题）" : "CH.02 // 全部多选打乱混合 · 非考沙盒（110 题）"}
              </div>
              <h1 class="home-hero-title">
                ${isExam ? "全部章节打乱混合刷题" : "全部多选题打乱混合专练"}
              </h1>
              <p class="home-hero-desc">
                ${
                  isExam
                    ? "跨 8 个章节彻底打乱出题，每题答完立刻展示简洁考点解析；做错自动收入独立错题册，返回上一题只读锁定不可重做。"
                    : "独立于期末主进度的多选题专练，全库打乱出题，错题与收藏均独立保存。"
                }
              </p>
              <div class="home-hero-actions">
                <button class="btn-primary" data-action="start-mixed-unseen">
                  全部混合刷题（优先未做打乱） →
                </button>
                <button class="btn-ghost" data-action="start-mixed-random">
                  全库纯随机乱序刷
                </button>
              </div>
            </div>

            <div class="panel panel-compact" style="background:rgba(16,19,24,0.85);">
              <div class="scope-title mono">
                <span>PROGRESS OVERVIEW</span>
                <span style="color:var(--sig-ok);">正确率 ${stats.accuracy}%</span>
              </div>
              <div class="progress-track" style="height:7px;margin-bottom:10px;">
                <div class="progress-fill" style="width:${progressPct}%"></div>
              </div>
              <div class="metric-grid">
                <div class="metric-cell">
                  <div class="metric-label mono">已刷进度</div>
                  <div class="metric-value accent mono">${stats.studied}/${stats.total}</div>
                </div>
                <div class="metric-cell">
                  <div class="metric-label mono">待攻克错题</div>
                  <div class="metric-value mono" style="color:var(--sig-err);">${stats.wrongBookCount}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Standalone Modules Row: Wrong Book + Favorites + Mock -->
        <div class="home-quick-row cols-3">
          <button class="quick-card" style="border-color:rgba(239,68,68,0.35);background:linear-gradient(135deg, rgba(239,68,68,0.08), var(--bg-panel));" data-action="switch-mode" data-mode="wrongbook">
            <div>
              <div class="mono" style="font-size:11px;color:var(--sig-err);">WRONG BOOK MODULE</div>
              <div style="font-size:15.5px;font-weight:700;color:#fff;margin-top:2px;">错题册模块（${stats.wrongBookCount} 题）</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">按章筛选 · 背题看解析 · 一键打乱重刷</div>
            </div>
            <span class="mono" style="color:var(--sig-err);font-size:18px;">→</span>
          </button>

          <button class="quick-card" data-action="switch-mode" data-mode="favorites">
            <div>
              <div class="mono" style="font-size:11px;color:#fbbf24;">FAVORITES</div>
              <div style="font-size:15.5px;font-weight:700;color:#fff;margin-top:2px;">我的收藏夹（${stats.favCount} 题）</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">重点易混题速览与专项巩固</div>
            </div>
            <span class="mono" style="color:#fbbf24;font-size:18px;">→</span>
          </button>

          ${
            isExam
              ? `<button class="quick-card" data-action="switch-mode" data-mode="mock">
                  <div>
                    <div class="mono" style="font-size:11px;color:var(--ch-accent);">MOCK EXAM</div>
                    <div style="font-size:15.5px;font-weight:700;color:#fff;margin-top:2px;">考前全真模拟考</div>
                    <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">单选+判断倒计时 · 错题自动入册</div>
                  </div>
                  <span class="mono" style="color:var(--ch-accent);font-size:18px;">→</span>
                </button>`
              : `<button class="quick-card" data-action="switch-channel" data-channel="exam">
                  <div>
                    <div class="mono" style="font-size:11px;color:#f59e0b;">CH.01 // EXAM CORE</div>
                    <div style="font-size:15.5px;font-weight:700;color:#fff;margin-top:2px;">切回期末主信道</div>
                    <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">单选 + 判断 310 题期末必考区</div>
                  </div>
                  <span class="mono" style="color:#f59e0b;font-size:18px;">→</span>
                </button>`
          }
        </div>

        ${
          isExam
            ? `<button class="quick-card cyan-accent" data-action="switch-channel" data-channel="multi">
                <div>
                  <div class="mono" style="font-size:11px;color:var(--sig-cyan);">ISOLATED // NON-EXAM SANDBOX</div>
                  <div style="font-size:14.5px;font-weight:700;color:#fff;margin-top:2px;">多选拓展模块（110 题 · 期末不考 · 独立进度隔离）</div>
                </div>
                <span class="mono" style="color:var(--sig-cyan);font-size:18px;">→</span>
              </button>`
            : ""
        }

        <!-- Chapter Selection Grid -->
        <section>
          <div class="home-section-head">
            <span class="mono" style="font-size:12px;color:var(--ch-accent);font-weight:700;">CHAPTERS // 选择章节专项刷题</span>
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
            <strong class="mono">SYSTEM CONFIG & BACKUP</strong>
            <button class="icon-btn" data-action="close-settings">✕</button>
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
    const stats = STORE.getChannelStats(state, ui.channel, getChannelQuestions());

    let mainBody = "";
    if (ui.mode === "home") {
      mainBody = renderHomeDashboard(stats);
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
        render();
        break;
      }
      case "go-home":
        stopMockTimer();
        ui.mode = "home";
        render();
        break;
      case "start-mixed-unseen":
        ui.mode = "mixed";
        startMixedSession(true);
        render();
        break;
      case "start-mixed-random":
        ui.mode = "mixed";
        startMixedSession(false);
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
        startChapterSession(target.dataset.chapter || null);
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

  // ---------------- KEYBOARD SHORTCUTS ----------------
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "TEXTAREA" || tag === "INPUT") {
      if (e.key === "Escape") e.target.blur();
      return;
    }
    if (ui.showSettings) {
      if (e.key === "Escape") {
        ui.showSettings = false;
        render();
      }
      return;
    }

    if (ui.mode === "mixed" || ui.mode === "chapters") {
      const q = currentQuestion();
      if (!q) return;
      const key = e.key.toUpperCase();

      if (key === "S") {
        e.preventDefault();
        const starred = STORE.toggleFavorite(state, q.id);
        showToast(starred ? "★ 已加入收藏夹" : "已取消收藏");
        render();
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveQuestion(-1);
        return;
      }
      if (e.key === "ArrowRight" && ui.session.submitted) {
        e.preventDefault();
        moveQuestion(1);
        return;
      }

      if (!ui.session.submitted) {
        if (q.type === "judge") {
          if (key === "T" || key === "1" || key === "A") { e.preventDefault(); handleOptionClick("T"); }
          else if (key === "F" || key === "2" || key === "B") { e.preventDefault(); handleOptionClick("F"); }
        } else {
          const mapIdx = { "1": 0, "2": 1, "3": 2, "4": 3, "5": 4, A: 0, B: 1, C: 2, D: 3, E: 4 };
          if (key in mapIdx && ui.session.displayOptions[mapIdx[key]]) {
            e.preventDefault();
            handleOptionClick(ui.session.displayOptions[mapIdx[key]].origKey);
          } else if (q.type === "multi" && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            evaluateCurrentAnswer();
          }
        }
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        moveQuestion(1);
      }
    }
  });

  render();
})();
