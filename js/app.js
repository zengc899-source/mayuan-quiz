/* ==========================================================================
   OBSIDIAN LAB // 马原刷题引擎主控制器
   ========================================================================== */

(function () {
  const BANK = window.MAYUAN_BANK;
  const EB = window.EbbinghausEngine;

  if (!BANK || !EB) {
    document.getElementById("app").innerHTML =
      '<div class="empty-state">题库或记忆引擎加载失败，请确认 data/questions.js 存在。</div>';
    return;
  }

  const EXAM_QUESTIONS = BANK.questions.filter((q) => q.type === "single" || q.type === "judge");
  const MULTI_QUESTIONS = BANK.questions.filter((q) => q.type === "multi");
  const QUESTION_MAP = Object.fromEntries(BANK.questions.map((q) => [q.id, q]));

  let state = EB.loadState();

  // Ephemeral UI / session state
  const ui = {
    channel: "exam", // 'exam' | 'multi'
    mode: "home", // 'home' | 'ebbinghaus' | 'chapters' | 'wrongbook' | 'favorites' | 'mock'
    showSettings: false,
    toastTimer: null,
    autoNextTimer: null,

    // Active study session (used for ebbinghaus, random, chapter, wrongbook, favorites drills)
    session: {
      source: "ebbinghaus", // 'ebbinghaus' | 'random' | 'chapter' | 'wrongbook' | 'favorites'
      chapterId: null,
      filterType: "all",   // 'all' | 'single' | 'judge'
      filterStatus: "all", // 'all' | 'unseen' | 'due' | 'wrong'
      queue: [],
      cursor: 0,
      isProactive: false,
      displayOptions: [], // [{ dispKey, origKey, text }]
      optionsCache: {},   // cursor -> displayOptions (keeps option order stable when going back)
      history: {},        // cursor -> { selected: [], submitted: true, isCorrect, lastResult, tuneChoice }
      selected: new Set(),
      submitted: false,
      isCorrect: false,
      lastResult: null, // { prevStage, nextLabel }
      tuneChoice: null, // null | 'lucky' | 'easy'
      sessionDone: 0,
      sessionCorrect: 0,
    },

    // Mock exam state (CH.01 exam only)
    mock: {
      phase: "setup", // 'setup' | 'running' | 'result'
      singleCount: 40,
      judgeCount: 10,
      durationMin: 30,
      questions: [],
      answers: {}, // qid -> 'A'|'T'|...
      cursor: 0,
      remainingSec: 0,
      timerId: null,
      reviewFilter: "wrong", // 'wrong' | 'all'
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
    ui.toastTimer = setTimeout(() => el.remove(), 2400);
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
    const shuffled = shuffleArray(q.options);
    return shuffled.map((o, idx) => ({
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
      isProactive: !!extra.isProactive,
      displayOptions: firstOpts,
      optionsCache: queue.length ? { 0: firstOpts } : {},
      history: {},
      selected: new Set(),
      submitted: false,
      isCorrect: false,
      lastResult: null,
      tuneChoice: null,
    };
  }

  function startEbbinghausSession() {
    const qs = getChannelQuestions();
    const built = EB.buildEbbinghausQueue(state, ui.channel, qs);
    initSessionQueue("ebbinghaus", built.queue, { isProactive: built.isProactive });
  }

  function startRandomMixedSession() {
    const qs = shuffleArray(getChannelQuestions());
    initSessionQueue("random", qs);
  }

  function startChapterSession(chapterId) {
    const store = state.progress[ui.channel];
    const now = Date.now();
    let qs = getChannelQuestions().filter((q) => !chapterId || q.chapterId === chapterId);

    if (ui.channel === "exam" && ui.session.filterType !== "all") {
      qs = qs.filter((q) => q.type === ui.session.filterType);
    }
    if (ui.session.filterStatus === "unseen") {
      qs = qs.filter((q) => !store[q.id]);
    } else if (ui.session.filterStatus === "due") {
      qs = qs.filter((q) => store[q.id] && store[q.id].dueAt <= now);
    } else if (ui.session.filterStatus === "wrong") {
      qs = qs.filter((q) => store[q.id] && store[q.id].wrongCount > 0);
    }

    initSessionQueue("chapter", qs, { chapterId });
  }

  function getChannelWrongQuestions() {
    const qs = getChannelQuestions();
    return qs
      .filter((q) => state.wrongBook[q.id])
      .sort((a, b) => {
        const wa = state.wrongBook[a.id];
        const wb = state.wrongBook[b.id];
        return (wb.lastWrongAt || 0) - (wa.lastWrongAt || 0) || (wb.count || 0) - (wa.count || 0);
      });
  }

  function getChannelFavoriteQuestions() {
    const qs = getChannelQuestions();
    return qs
      .filter((q) => state.favorites[q.id])
      .sort((a, b) => (state.favorites[b.id] || 0) - (state.favorites[a.id] || 0));
  }

  function startNotebookDrill(kind) {
    const list = kind === "wrongbook" ? getChannelWrongQuestions() : getChannelFavoriteQuestions();
    if (list.length === 0) {
      showToast(kind === "wrongbook" ? "当前信道暂无错题" : "当前信道暂无收藏题目");
      return;
    }
    ui.mode = "ebbinghaus";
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
      if (ui.session.source === "ebbinghaus") {
        startEbbinghausSession();
        showToast("已刷新艾宾浩斯打乱队列");
      } else {
        ui.session.cursor = ui.session.queue.length;
      }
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
      ui.session.lastResult = saved.lastResult;
      ui.session.tuneChoice = saved.tuneChoice;
    } else {
      ui.session.selected = new Set();
      ui.session.submitted = false;
      ui.session.isCorrect = false;
      ui.session.lastResult = null;
      ui.session.tuneChoice = null;
    }
    render();
  }

  function evaluateCurrentAnswer() {
    const q = currentQuestion();
    if (!q || ui.session.submitted) return;
    if (ui.session.selected.size === 0) return;

    const pickedOrig = Array.from(ui.session.selected).sort().join("");
    const isCorrect = pickedOrig === q.answer;

    const res = EB.recordAnswer(state, ui.channel, q.id, isCorrect);
    ui.session.submitted = true;
    ui.session.isCorrect = isCorrect;
    ui.session.lastResult = res;
    ui.session.tuneChoice = null;
    ui.session.sessionDone++;
    if (isCorrect) ui.session.sessionCorrect++;

    // Persist into session history so navigating back locks this question
    ui.session.history[ui.session.cursor] = {
      selected: Array.from(ui.session.selected),
      submitted: true,
      isCorrect,
      lastResult: res,
      tuneChoice: null,
    };

    // If wrong in Ebbinghaus mode, re-queue 3~5 cards later for short-term reinforcement
    if (!isCorrect && ui.session.source === "ebbinghaus") {
      const insertAt = Math.min(ui.session.cursor + 4, ui.session.queue.length);
      ui.session.queue.splice(insertAt, 0, q);
    }

    render();

    if (isCorrect && state.settings.autoNextOnCorrect) {
      clearAutoNext();
      ui.autoNextTimer = setTimeout(() => {
        if (ui.session.submitted && ui.session.isCorrect && !ui.session.tuneChoice) {
          moveQuestion(1);
        }
      }, 650);
    }
  }

  function handleOptionClick(origKey) {
    const q = currentQuestion();
    if (!q || ui.session.submitted) return;

    if (q.type === "multi") {
      if (ui.session.selected.has(origKey)) {
        ui.session.selected.delete(origKey);
      } else {
        ui.session.selected.add(origKey);
      }
      render();
    } else {
      ui.session.selected = new Set([origKey]);
      evaluateCurrentAnswer();
    }
  }

  function handleFineTune(kind) {
    clearAutoNext();
    const q = currentQuestion();
    if (!q || !ui.session.submitted || !ui.session.isCorrect || !ui.session.lastResult) return;
    const tuned = EB.fineTuneCorrect(state, ui.channel, q.id, ui.session.lastResult.prevStage, kind);
    if (tuned) {
      ui.session.tuneChoice = kind;
      ui.session.lastResult = { ...ui.session.lastResult, nextLabel: tuned.nextLabel, rec: tuned.rec };
      if (ui.session.history[ui.session.cursor]) {
        ui.session.history[ui.session.cursor].tuneChoice = kind;
        ui.session.history[ui.session.cursor].lastResult = ui.session.lastResult;
      }
      showToast(kind === "lucky" ? `已降档巩固 · ${tuned.nextLabel}后复现` : `已秒杀跳级 · ${tuned.nextLabel}后复习`);
      render();
    }
  }

  function handleNoteInput(qid, val) {
    clearAutoNext();
    if (val.trim()) {
      state.notes[qid] = val;
    } else {
      delete state.notes[qid];
    }
    EB.saveState(state);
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
    ui.mock.answers = {};
    ui.mock.cursor = 0;
    ui.mock.remainingSec = dur * 60;
    ui.mock.phase = "running";
    ui.mock.resultSummary = null;

    ui.mock.timerId = setInterval(() => {
      ui.mock.remainingSec--;
      const timerEl = document.getElementById("mock-timer-readout");
      if (timerEl) timerEl.textContent = formatClock(ui.mock.remainingSec);
      if (ui.mock.remainingSec <= 0) {
        submitMockExam(true);
      }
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
        // Also gently reward correct answers in exam Ebbinghaus if unseen
        if (!state.progress.exam[q.id]) {
          EB.recordAnswer(state, "exam", q.id, true);
        }
      } else {
        wrongIds.push(q.id);
      }
    });

    if (wrongIds.length > 0) {
      EB.injectMockWrongs(state, wrongIds);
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
    EB.saveState(state);

    ui.mock.resultSummary = { ...record, wrongIds };
    ui.mock.phase = "result";
    ui.mock.reviewFilter = wrongIds.length > 0 ? "wrong" : "all";
    showToast(
      autoSubmit
        ? `时间到已自动交卷 · ${wrongIds.length} 道错题已推入艾宾浩斯队列`
        : `交卷完成 · ${wrongIds.length} 道错题已推入艾宾浩斯队列`
    );
    render();
  }

  function formatClock(sec) {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  // ---------------- SVG OSCILLOSCOPE GENERATOR ----------------
  function renderOscilloscopeSvg(stage, maxStage, retentionPct) {
    const accent = ui.channel === "exam" ? "#f59e0b" : "#38bdf8";
    const s = Math.max(0, Math.min(stage, maxStage));
    // Build sawtooth reinforcement curve based on stage
    let pathD = "M 6 14";
    const hops = Math.max(1, Math.min(s + 1, 4));
    const segW = 204 / hops;
    const dots = [];

    for (let i = 0; i < hops; i++) {
      const x0 = 6 + i * segW;
      const x1 = x0 + segW;
      const decayY = Math.min(68, 56 - i * 11);
      const ctrlX = x0 + segW * 0.45;
      pathD += ` Q ${ctrlX.toFixed(1)} ${(decayY + 6).toFixed(1)}, ${x1.toFixed(1)} ${decayY.toFixed(1)}`;
      if (i < hops - 1) {
        pathD += ` L ${x1.toFixed(1)} 14`;
        dots.push({ x: x1, y: 14, color: "#10b981" });
      } else {
        dots.push({ x: x1, y: decayY, color: accent });
      }
    }

    return `
      <svg viewBox="0 0 220 82" style="width:100%;height:82px;display:block;">
        <line x1="0" y1="72" x2="220" y2="72" stroke="#232832" stroke-width="1"/>
        <line x1="0" y1="42" x2="220" y2="42" stroke="#232832" stroke-dasharray="3 3" stroke-width="1"/>
        <line x1="0" y1="14" x2="220" y2="14" stroke="#1e232d" stroke-width="1"/>
        <!-- Natural forgetting baseline -->
        <path d="M 6 14 Q 44 64, 118 70" fill="none" stroke="#4b5563" stroke-width="1.3" stroke-dasharray="3 2"/>
        <!-- Spaced repetition waveform -->
        <path d="${pathD}" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round"/>
        ${dots.map((d) => `<circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="3.2" fill="${d.color}"/>`).join("")}
        <text x="216" y="11" text-anchor="end" fill="#6b7280" font-size="9" font-family="monospace">R=${retentionPct}%</text>
      </svg>
    `;
  }

  // ---------------- RENDER COMPONENTS ----------------
  function renderHeader() {
    const schedule = EB.getSchedule(state);
    return `
      <header class="telemetry-bar">
        <div class="brand-group">
          <span class="status-led"></span>
          <span class="brand-title mono">OBSIDIAN // 马原刷题</span>
          <button class="rhythm-pill mono" data-action="toggle-rhythm" title="点击切换遗忘曲线节奏">
            ${schedule.code} · ${schedule.label}
          </button>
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
    const dueAndNew = stats.dueNow + stats.unseen;
    const wrongLen = getChannelWrongQuestions().length;
    const favLen = getChannelFavoriteQuestions().length;
    return `
      ${
        !isExam
          ? `<div class="sandbox-banner">
              <div><strong class="mono">ISOLATED SANDBOX // NON-EXAM</strong> · 独立多选题模块（共 ${MULTI_QUESTIONS.length} 题），记忆队列与统计完全隔离，不污染期末主进度与模拟考。</div>
              <span class="mono" style="color:#38bdf8;">CH.02 ACTIVE</span>
            </div>`
          : ""
      }
      <div class="mode-strip">
        <div class="mode-tabs">
          <button class="mode-tab ${ui.mode === "home" ? "active" : ""}" data-action="switch-mode" data-mode="home">
            <span>主页总览</span>
          </button>
          <button class="mode-tab ${ui.mode === "ebbinghaus" ? "active" : ""}" data-action="switch-mode" data-mode="ebbinghaus">
            <span>全部混合刷题</span>
            <span class="badge-count mono">${stats.dueNow > 0 ? `到期 ${stats.dueNow}` : `剩余 ${dueAndNew}`}</span>
          </button>
          <button class="mode-tab ${ui.mode === "wrongbook" ? "active" : ""}" data-action="switch-mode" data-mode="wrongbook">
            <span>错题册</span>
            <span class="badge-count mono">${wrongLen}</span>
          </button>
          <button class="mode-tab ${ui.mode === "favorites" ? "active" : ""}" data-action="switch-mode" data-mode="favorites">
            <span>收藏夹</span>
            <span class="badge-count mono">${favLen}</span>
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
          ${isExam ? "期末考库" : "多选沙盒"}：已学 <strong style="color:#fff;">${stats.studied}</strong> / ${stats.total} 题
        </div>
      </div>
    `;
  }

  function renderSidebar(stats, q) {
    const schedule = EB.getSchedule(state);
    const rec = q ? state.progress[ui.channel][q.id] : null;
    const stage = rec ? rec.stage : 0;
    const retention = rec ? Math.round(EB.estimateRetention(rec, schedule) * 100) : stats.avgRetention;

    return `
      <aside class="sidebar-stack">
        <div class="panel panel-compact">
          <div class="scope-title mono">
            <span>EBBINGHAUS // SCOPE</span>
            <span style="color:var(--ch-accent);">${schedule.code}</span>
          </div>
          ${renderOscilloscopeSvg(stage, stats.maxStage, retention)}
          <div class="metric-grid" style="margin-top:10px;">
            <div class="metric-cell">
              <div class="metric-label mono">待复习 DUE</div>
              <div class="metric-value accent mono">${stats.dueNow}</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label mono">记忆保持率</div>
              <div class="metric-value ok mono">${stats.avgRetention}%</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label mono">今日已刷</div>
              <div class="metric-value mono">${stats.todayCount}</div>
            </div>
            <div class="metric-cell">
              <div class="metric-label mono">已稳固掌握</div>
              <div class="metric-value mono">${stats.mastered}<span style="font-size:12px;color:var(--text-muted);">/${stats.total}</span></div>
            </div>
          </div>
        </div>

        ${
          q
            ? `<div class="panel panel-compact">
                <div class="scope-title mono">
                  <span>CURRENT STAGE</span>
                  <span style="color:#fff;">${stage} / ${stats.maxStage}</span>
                </div>
                <div class="stage-bars" style="grid-template-columns:repeat(${stats.maxStage}, 1fr);">
                  ${Array.from({ length: stats.maxStage }, (_, i) => {
                    const cls = i < stage ? (stage >= Math.min(5, stats.maxStage) ? "mastered" : "filled") : "";
                    return `<div class="stage-seg ${cls}" title="阶段 ${i + 1}: ${schedule.labels[i]}"></div>`;
                  }).join("")}
                </div>
                <div class="mono" style="margin-top:8px;font-size:11.5px;color:var(--text-secondary);display:flex;justify-content:space-between;">
                  <span>对 ${rec ? rec.correctCount : 0} · 错 ${rec ? rec.wrongCount : 0}</span>
                  <span>${rec ? (rec.dueAt <= Date.now() ? "已到期" : EB.formatDuration(rec.dueAt - Date.now()) + "后") : "新题"}</span>
                </div>
              </div>`
            : ""
        }

        <div class="panel panel-compact">
          <div class="scope-title mono"><span>KEYBOARD DECK</span></div>
          <div class="shortcut-hint">
            <div><kbd>1</kbd>-<kbd>5</kbd> 或 <kbd>A</kbd>-<kbd>E</kbd> 选择选项</div>
            <div><kbd>T</kbd>/<kbd>F</kbd> 判断对错 · <kbd>Enter</kbd>/<kbd>Space</kbd> 确认/下一题</div>
            <div><kbd>S</kbd> 收藏/取消 · <kbd>Q</kbd> 蒙对 · <kbd>E</kbd> 秒杀 · <kbd>N</kbd> 笔记</div>
          </div>
        </div>
      </aside>
    `;
  }

  function renderQuestionDeck(stats) {
    const q = currentQuestion();
    if (!q) {
      return `
        <div class="panel empty-state">
          <div class="mono" style="font-size:14px;color:var(--sig-ok);font-weight:700;">● ALL SIGNALS CLEARED</div>
          <p style="margin:10px 0 18px;font-size:14px;">
            ${
              ui.session.source === "chapter"
                ? "当前筛选条件下的题目已全部刷完！"
                : "当前信道暂无到期或未学题目，可以点击下方提前巩固，或切换到「章节专项 / 模拟考」。"
            }
          </p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            ${
              ui.session.source === "chapter"
                ? `<button class="btn-primary" data-action="back-chapters">返回章节列表</button>`
                : `<button class="btn-primary" data-action="reload-ebbinghaus">刷新复习队列</button>`
            }
          </div>
        </div>
      `;
    }

    const typeLabel = q.type === "single" ? "单选题" : q.type === "multi" ? "多选题" : "判断题";
    const noteVal = state.notes[q.id] || "";
    const isStarred = !!state.favorites[q.id];
    const sourceBadge =
      ui.session.source === "random"
        ? "全库随机混合"
        : ui.session.source === "wrongbook"
        ? "错题册专练"
        : ui.session.source === "favorites"
        ? "收藏夹专练"
        : ui.session.isProactive
        ? "提前巩固模式"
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
                : `<div class="mono" style="font-size:12px;color:var(--text-muted);">直接点击选项或按键盘快捷键极速作答</div>
                   <div style="display:flex;gap:8px;">
                     ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                     <button class="btn-ghost" data-action="next-q">跳过 →</button>
                   </div>`
              : `<div class="signal-readout mono ${ui.session.isCorrect ? "ok" : "err"}">
                  ${
                    ui.session.isCorrect
                      ? `● SIGNAL LOCKED // 下次复习 +${ui.session.lastResult.nextLabel}`
                      : `▲ DECAY RESET // 正确答案：${answerDisplay}（已收录错题册）`
                  }
                </div>
                <div class="tune-group">
                  ${ui.session.cursor > 0 ? `<button class="btn-ghost" data-action="prev-q">← 上一题</button>` : ""}
                  ${
                    ui.session.isCorrect
                      ? `<button class="btn-ghost ${ui.session.tuneChoice === "lucky" ? "active-warn" : ""}" data-action="tune" data-kind="lucky">蒙对降档 [Q]</button>
                         <button class="btn-ghost ${ui.session.tuneChoice === "easy" ? "active-ok" : ""}" data-action="tune" data-kind="easy">秒杀跳级 [E]</button>`
                      : ""
                  }
                  <button class="btn-primary" data-action="next-q">下一题 [Enter] →</button>
                </div>`
          }
        </div>

        <div class="note-box">
          <div class="note-header mono">
            <span>PERSONAL MNEMONIC // 个人速记口诀 [N]</span>
            <span>自动保存本地</span>
          </div>
          <textarea id="note-textarea" class="note-input" data-qid="${q.id}" placeholder="写一句自己的口诀、易混点提示...">${escapeHtml(noteVal)}</textarea>
        </div>
      </div>
    `;
  }

  function renderChaptersOverview() {
    const chQsAll = getChannelQuestions();
    const store = state.progress[ui.channel];
    const now = Date.now();

    return `
      <div class="panel" style="display:flex;flex-direction:column;gap:16px;">
        <div class="panel-header">
          <div class="filter-row">
            <span class="mono" style="margin-right:4px;">筛选：</span>
            ${
              ui.channel === "exam"
                ? ["all:全部题型", "single:仅单选", "judge:仅判断"]
                    .map((item) => {
                      const [val, lbl] = item.split(":");
                      return `<button class="chip-btn ${ui.session.filterType === val ? "active" : ""}" data-action="set-filter-type" data-val="${val}">${lbl}</button>`;
                    })
                    .join("")
                : `<span class="q-tag accent">仅多选题</span>`
            }
          </div>
          <div class="filter-row">
            ${["all:全部状态", "unseen:未做", "due:待复习", "wrong:曾做错"]
              .map((item) => {
                const [val, lbl] = item.split(":");
                return `<button class="chip-btn ${ui.session.filterStatus === val ? "active" : ""}" data-action="set-filter-status" data-val="${val}">${lbl}</button>`;
              })
              .join("")}
          </div>
        </div>

        <div class="chapter-grid">
          ${BANK.chapters
            .map((ch) => {
              const qs = chQsAll.filter((q) => q.chapterId === ch.id);
              const studied = qs.filter((q) => store[q.id]).length;
              const due = qs.filter((q) => store[q.id] && store[q.id].dueAt <= now).length;
              const wrong = qs.filter((q) => store[q.id] && store[q.id].wrongCount > 0).length;
              const pct = qs.length ? Math.round((studied / qs.length) * 100) : 0;
              return `
                <button class="chapter-card" data-action="open-chapter" data-chapter="${ch.id}">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="mono" style="font-size:12px;color:var(--ch-accent);font-weight:700;">${ch.short}</span>
                    <span class="mono" style="font-size:11px;color:var(--text-muted);">${studied}/${qs.length} 题</span>
                  </div>
                  <div style="font-size:13.5px;font-weight:600;color:#fff;line-height:1.4;">${escapeHtml(ch.title.replace(/^[^·]+·\s*/, ""))}</div>
                  <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                  <div class="mono" style="font-size:11px;color:var(--text-secondary);display:flex;justify-content:space-between;">
                    <span>到期 ${due}</span>
                    <span>曾错 ${wrong}</span>
                  </div>
                </button>
              `;
            })
            .join("")}
        </div>

        <div style="display:flex;justify-content:flex-end;">
          <button class="btn-primary" data-action="open-chapter" data-chapter="">按当前筛选刷全库 →</button>
        </div>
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
                <div style="font-size:12px;color:var(--text-muted);">交卷后所有错题将自动推入艾宾浩斯遗忘队列</div>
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
              ${q.options
                .map((opt) => {
                  const isSel = picked === opt.key;
                  const kLbl = q.type === "judge" ? (opt.key === "T" ? "√" : "×") : opt.key;
                  return `
                    <button class="opt-btn ${isSel ? "selected" : ""}" data-action="mock-pick" data-key="${opt.key}">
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

    // Result Phase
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
                ? `<div style="font-size:12.5px;color:#fcd34d;margin-top:4px;">✓ ${sum.wrongCount} 道错题已自动注入 CH.01 艾宾浩斯待复习队列</div>`
                : `<div style="font-size:12.5px;color:var(--sig-ok);margin-top:4px;">★ 满分通关！</div>`
            }
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn-ghost" data-action="reset-mock">再考一场</button>
            ${
              sum.wrongCount > 0
                ? `<button class="btn-primary" data-action="go-review-wrongs">立即去艾宾浩斯复习错题 →</button>`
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
              <div style="font-weight:600;">艾宾浩斯遗忘曲线节奏</div>
              <div style="font-size:12px;color:var(--text-muted);">
                ${s.rhythm === "normal" ? "常规：5分→30分→12时→1天→2天→4天→7天→15天" : "冲刺：5分→20分→2时→8时→1天→2天→4天"}
              </div>
            </div>
            <button class="btn-ghost" data-action="toggle-rhythm">${s.rhythm === "normal" ? "切至冲刺" : "切回常规"}</button>
          </div>

          <div class="setting-row">
            <div>
              <div style="font-weight:600;">答对自动切下一题</div>
              <div style="font-size:12px;color:var(--text-muted);">答对后短暂停留即切题（答错始终停留）</div>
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

  function renderNotebookView(kind) {
    const isWrong = kind === "wrongbook";
    const list = isWrong ? getChannelWrongQuestions() : getChannelFavoriteQuestions();
    const title = isWrong ? "错题册 // 做过的错题汇总" : "收藏夹 // 重点题目收藏";

    if (list.length === 0) {
      return `
        <div class="panel empty-state">
          <div class="mono" style="font-size:14px;color:var(--ch-accent);font-weight:700;">${title}</div>
          <p style="margin:12px 0 18px;font-size:13.5px;">
            ${isWrong ? "太棒了！当前信道还没有错题记录，做错的题目会自动收录到这里。" : "还没有收藏任何题目。刷题时点击右上角「☆ 收藏」或按 S 键即可加入收藏夹。"}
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
            <span class="mono" style="color:var(--ch-accent);font-weight:700;">${title}（共 ${list.length} 题）</span>
          </div>
          <button class="btn-primary" data-action="drill-notebook" data-kind="${kind}">
            ${isWrong ? "打乱重刷全部错题 →" : "打乱重刷全部收藏 →"}
          </button>
        </div>

        <div class="notebook-list">
          ${list
            .map((q, i) => {
              const typeLabel = q.type === "single" ? "单选" : q.type === "multi" ? "多选" : "判断";
              const isStarred = !!state.favorites[q.id];
              const wb = state.wrongBook[q.id];
              const ansText = q.type === "judge" ? (q.answer === "T" ? "正确（√）" : "错误（×）") : q.answer;
              const note = state.notes[q.id];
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
                  ${
                    note
                      ? `<div style="font-size:12px;color:#fcd34d;padding-left:2px;">📝 个人速记：${escapeHtml(note)}</div>`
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
    const schedule = EB.getSchedule(state);
    const wrongLen = getChannelWrongQuestions().length;
    const favLen = getChannelFavoriteQuestions().length;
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
                ${isExam ? "全部章节打乱混合 · 艾宾浩斯智能刷题" : "全部多选题打乱混合 · 独立记忆队列"}
              </h1>
              <p class="home-hero-desc">
                ${
                  isExam
                    ? `跨章节完全打乱出题，优先巩固到期易忘题（当前到期 ${stats.dueNow} 题），每题附带简洁考点解析，节奏当前为「${schedule.label}」。`
                    : `独立于期末主进度的多选题专练，全库打乱出题并附带精简解析。`
                }
              </p>
              <div class="home-hero-actions">
                <button class="btn-primary" data-action="start-mixed-ebbinghaus">
                  开始全库混合复习（艾宾浩斯） →
                </button>
                <button class="btn-ghost" data-action="start-mixed-random">
                  全库纯随机乱序刷
                </button>
              </div>
            </div>

            <div class="panel panel-compact" style="background:rgba(16,19,24,0.85);">
              <div class="scope-title mono">
                <span>RETENTION TELEMETRY</span>
                <span style="color:var(--sig-ok);">${stats.avgRetention}%</span>
              </div>
              ${renderOscilloscopeSvg(Math.min(Math.round((stats.mastered / Math.max(1, stats.total)) * stats.maxStage), stats.maxStage), stats.maxStage, stats.avgRetention)}
              <div class="metric-grid" style="margin-top:8px;">
                <div class="metric-cell">
                  <div class="metric-label mono">待复习</div>
                  <div class="metric-value accent mono">${stats.dueNow}</div>
                </div>
                <div class="metric-cell">
                  <div class="metric-label mono">已稳固</div>
                  <div class="metric-value ok mono">${stats.mastered}/${stats.total}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Quick Jump Row: Wrong Book + Favorites + Mock/Sandbox -->
        <div class="home-quick-row cols-3">
          <button class="quick-card" data-action="switch-mode" data-mode="wrongbook">
            <div>
              <div class="mono" style="font-size:11px;color:var(--sig-err);">WRONG BOOK</div>
              <div style="font-size:15px;font-weight:700;color:#fff;margin-top:2px;">做过的错题册（${wrongLen} 题）</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">查看解析背题 · 一键打乱重刷</div>
            </div>
            <span class="mono" style="color:var(--sig-err);font-size:18px;">→</span>
          </button>

          <button class="quick-card" data-action="switch-mode" data-mode="favorites">
            <div>
              <div class="mono" style="font-size:11px;color:#fbbf24;">FAVORITES</div>
              <div style="font-size:15px;font-weight:700;color:#fff;margin-top:2px;">我的收藏夹（${favLen} 题）</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">重点易混题速览与专项巩固</div>
            </div>
            <span class="mono" style="color:#fbbf24;font-size:18px;">→</span>
          </button>

          ${
            isExam
              ? `<button class="quick-card" data-action="switch-mode" data-mode="mock">
                  <div>
                    <div class="mono" style="font-size:11px;color:var(--ch-accent);">MOCK EXAM</div>
                    <div style="font-size:15px;font-weight:700;color:#fff;margin-top:2px;">考前全真模拟考</div>
                    <div style="font-size:12px;color:var(--text-secondary);margin-top:3px;">单选+判断倒计时 · 错题自动入册</div>
                  </div>
                  <span class="mono" style="color:var(--ch-accent);font-size:18px;">→</span>
                </button>`
              : `<button class="quick-card" data-action="switch-channel" data-channel="exam">
                  <div>
                    <div class="mono" style="font-size:11px;color:#f59e0b;">CH.01 // EXAM CORE</div>
                    <div style="font-size:15px;font-weight:700;color:#fff;margin-top:2px;">切回期末主信道</div>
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

        <!-- Chapter Selection Grid right on Home -->
        <section>
          <div class="home-section-head">
            <div>
              <span class="mono" style="font-size:12px;color:var(--ch-accent);font-weight:700;">CHAPTERS // 选择章节专项刷题</span>
            </div>
          </div>
          ${renderChaptersOverview()}
        </section>
      </div>
    `;
  }

  function render() {
    document.body.dataset.channel = ui.channel;
    const stats = EB.getChannelStats(state, ui.channel, getChannelQuestions());

    let mainBody = "";
    if (ui.mode === "home") {
      mainBody = renderHomeDashboard(stats);
    } else if (ui.mode === "wrongbook") {
      mainBody = renderNotebookView("wrongbook");
    } else if (ui.mode === "favorites") {
      mainBody = renderNotebookView("favorites");
    } else if (ui.mode === "mock" && ui.channel === "exam") {
      mainBody = renderMockExam();
    } else if (ui.mode === "chapters" && ui.session.source !== "chapter") {
      mainBody = `<div class="workspace-grid">${renderChaptersOverview()}${renderSidebar(stats, null)}</div>`;
    } else {
      mainBody = `<div class="workspace-grid">${renderQuestionDeck(stats)}${renderSidebar(stats, currentQuestion())}</div>`;
    }

    document.getElementById("app").innerHTML = `
      <div class="app-shell">
        ${renderHeader()}
        ${renderModeStrip(stats)}
        ${mainBody}
      </div>
      ${renderSettingsModal()}
    `;

    // Bind dynamic listeners that don't bubble cleanly
    const noteEl = document.getElementById("note-textarea");
    if (noteEl) {
      noteEl.addEventListener("input", (e) => handleNoteInput(e.target.dataset.qid, e.target.value));
    }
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
        state = { ...EB.defaultState(), ...parsed };
        EB.saveState(state);
        startEbbinghausSession();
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
        startEbbinghausSession();
        render();
        break;
      }
      case "go-home":
        stopMockTimer();
        ui.mode = "home";
        render();
        break;
      case "start-mixed-ebbinghaus":
        ui.mode = "ebbinghaus";
        startEbbinghausSession();
        render();
        break;
      case "start-mixed-random":
        ui.mode = "ebbinghaus";
        startRandomMixedSession();
        render();
        break;
      case "switch-mode": {
        const m = target.dataset.mode;
        if (m !== "mock") stopMockTimer();
        ui.mode = m;
        if (m === "ebbinghaus") {
          startEbbinghausSession();
        } else if (m === "chapters") {
          ui.session.source = "ebbinghaus";
        } else if (m === "mock") {
          ui.mock.phase = "setup";
        }
        render();
        break;
      }
      case "toggle-rhythm": {
        state.settings.rhythm = state.settings.rhythm === "normal" ? "sprint" : "normal";
        EB.saveState(state);
        showToast(`已切换至 ${EB.getSchedule(state).label}`);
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
        EB.saveState(state);
        break;
      case "toggle-shuffle":
        state.settings.shuffleOptions = target.checked;
        EB.saveState(state);
        if (!ui.session.submitted) {
          ui.session.displayOptions = prepareDisplayOptions(currentQuestion());
        }
        render();
        break;
      case "export-json":
        handleExportJson();
        break;
      case "reset-channel":
        if (confirm(`确认清空当前「${ui.channel === "exam" ? "CH.01 期末主信道" : "CH.02 多选沙盒"}」的全部记忆进度吗？`)) {
          state.progress[ui.channel] = {};
          EB.saveState(state);
          startEbbinghausSession();
          ui.showSettings = false;
          showToast("当前信道进度已清空");
          render();
        }
        break;
      case "toggle-star": {
        const qid = target.dataset.qid;
        if (!qid) break;
        const starred = EB.toggleFavorite(state, qid);
        showToast(starred ? "★ 已加入收藏夹" : "已取消收藏");
        render();
        break;
      }
      case "remove-wrong": {
        const qid = target.dataset.qid;
        if (!qid) break;
        EB.removeFromWrongBook(state, qid);
        showToast("已从错题册移出");
        render();
        break;
      }
      case "drill-notebook":
        startNotebookDrill(target.dataset.kind);
        break;
      case "pick-option":
        handleOptionClick(target.dataset.key);
        break;
      case "submit-multi":
        evaluateCurrentAnswer();
        break;
      case "tune":
        handleFineTune(target.dataset.kind);
        break;
      case "next-q":
        moveQuestion(1);
        break;
      case "prev-q":
        moveQuestion(-1);
        break;
      case "reload-ebbinghaus":
        startEbbinghausSession();
        render();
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
      case "back-chapters":
        ui.mode = "home";
        ui.session.source = "ebbinghaus";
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
        if (confirm("确认现在交卷并判分吗？未答题目将按错题处理并推入艾宾浩斯队列。")) {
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
      case "go-review-wrongs":
        ui.mode = "ebbinghaus";
        startEbbinghausSession();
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

    // Active question deck shortcuts
    if (ui.mode === "ebbinghaus" || (ui.mode === "chapters" && ui.session.source === "chapter")) {
      const q = currentQuestion();
      if (!q) return;
      const key = e.key.toUpperCase();

      if (key === "N") {
        e.preventDefault();
        const el = document.getElementById("note-textarea");
        if (el) el.focus();
        return;
      }
      if (key === "S") {
        e.preventDefault();
        const starred = EB.toggleFavorite(state, q.id);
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
      } else {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          moveQuestion(1);
        } else if (key === "Q" && ui.session.isCorrect) {
          e.preventDefault();
          handleFineTune("lucky");
        } else if (key === "E" && ui.session.isCorrect) {
          e.preventDefault();
          handleFineTune("easy");
        }
      }
    }
  });

  // Boot
  startEbbinghausSession();
  render();
})();
