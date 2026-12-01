// ==UserScript==
// @name         通用自动翻页（定时定长）
// @namespace    https://example.com/
// @version      1.6
// @description  快捷键唤起，选择滚动元素，定时定长自动下翻；手动模式左键下翻、右键上翻；Alt 临时退出/恢复；兼容本地pdf viewer.html
// @match        *://*/*
// @match        *://*/*.pdf
// @grant        none
// @run-at       document-idle
// @noframes
// 更新日志
// 1.6：未选择滚动元素时，唤起自动进入选择模式，未进入翻页且选择了翻页元素，可以按alt进入手动控制
// ==/UserScript==

(function () {
  'use strict';

  if (window.__autoScrollPanelLoaded) return;
  window.__autoScrollPanelLoaded = true;

  const DEFAULT_INTERVAL = 3;
  const DEFAULT_STEP = 350;
  const DEFAULT_HINT = '快捷键 Alt+Shift+S 显示/隐藏';
  const SHORTCUT_CODE = 'KeyS';

  let host, shadow;
  let panel, floatingStop, manualHint, suspendHint;
  let selectBtn, startBtn, manualBtn, stopBtn, closeBtn, intervalInput, stepInput, targetInfo, hintEl;
  let highlight;
  let selectMode = false;
  let manualMode = false;
  let selectedElement = null;
  let scrollTarget = window;
  let timer = null;
  let isRunning = false;
  let isSuspended = false;
  let panelVisible = false;
  let restoreScrollBehavior = null;
  let dragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let altKeyDown = false;
  let altUsedInCombo = false;

  // ---------- 工具函数 ----------
  function isScrollable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.documentElement || el === document.body) return false;
    let style;
    try { style = getComputedStyle(el); } catch (e) { return false; }
    const oy = style.overflowY;
    if (!(oy === 'auto' || oy === 'scroll' || oy === 'overlay' || oy === 'hidden')) return false;
    return el.scrollHeight > el.clientHeight + 1;
  }

  function resolveScrollTarget(el) {
    if (!el) return window;
    if (isScrollable(el)) return el;
    let p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      if (isScrollable(p)) return p;
      p = p.parentElement;
    }
    return window;
  }

  function describeElement(el) {
    if (!el || el === window) return '窗口';
    if (el === document.documentElement) return '<html>';
    if (el === document.body) return '<body>';
    let s = el.tagName ? el.tagName.toLowerCase() : String(el);
    if (el.id) s += '#' + el.id;
    if (el.classList && el.classList.length) {
      s += '.' + Array.from(el.classList).slice(0, 2).join('.');
    }
    return s;
  }

  function updateTargetInfo() {
    if (!targetInfo) return;
    if (!selectedElement) {
      targetInfo.textContent = '默认：窗口';
      targetInfo.title = '';
      return;
    }
    const selectedDesc = describeElement(selectedElement);
    if (scrollTarget === window) {
      targetInfo.textContent = `选中：${selectedDesc} → 窗口`;
    } else if (scrollTarget === selectedElement) {
      targetInfo.textContent = `选中：${selectedDesc}（可滚动）`;
    } else {
      targetInfo.textContent = `选中：${selectedDesc} → 滚动：${describeElement(scrollTarget)}`;
    }
    targetInfo.title = targetInfo.textContent;
  }

  function setHint(text) {
    if (hintEl) hintEl.textContent = text;
  }

  function updateFloatingStop() {
    if (!floatingStop) return;
    floatingStop.style.display = (isRunning && !panelVisible && !manualMode && !isSuspended) ? 'block' : 'none';
  }

  function updateManualHint() {
    if (!manualHint) return;
    manualHint.style.display = (manualMode && !isSuspended) ? 'block' : 'none';
  }

  function updateSuspendHint() {
    if (!suspendHint) return;
    suspendHint.style.display = isSuspended ? 'block' : 'none';
    if (isSuspended) {
      const modeName = manualMode ? '手动模式' : '自动翻页';
      suspendHint.textContent = `已临时退出${modeName}：按 Alt 恢复`;
    }
  }

  function updateModeIndicators() {
    updateFloatingStop();
    updateManualHint();
    updateSuspendHint();
  }

  function clearTemporaryExit() {
    if (!isSuspended) return;
    isSuspended = false;
    updateModeIndicators();
  }

  function toggleTemporaryExit() {
    if (!isSuspended && !isRunning && !manualMode) return;
    isSuspended = !isSuspended;
    if (isSuspended) setPanelVisible(false);
    updateModeIndicators();
  }

  function setPanelVisible(v) {
    panelVisible = !!v;
    if (panel) panel.style.display = panelVisible ? 'block' : 'none';
    updateFloatingStop();
  }

  function getStepPx() {
    let stepPx = parseInt(stepInput.value, 10);
    if (!isFinite(stepPx) || stepPx <= 0) stepPx = DEFAULT_STEP;
    stepInput.value = stepPx;
    return stepPx;
  }

  function ensureTarget() {
    if (selectedElement && document.contains(selectedElement)) {
      scrollTarget = resolveScrollTarget(selectedElement);
    } else {
      selectedElement = null;
      scrollTarget = window;
    }
    updateTargetInfo();
  }

  function scrollByDelta(delta) {
    const target = scrollTarget;
    if (target === window) {
      window.scrollBy(0, delta);
    } else if (document.contains(target)) {
      target.scrollTop += delta;
    }
  }

  function makeInstant(target) {
    if (target === window) {
      const de = document.documentElement;
      const b = document.body;
      const oldDe = de.style.scrollBehavior;
      const oldB = b ? b.style.scrollBehavior : '';
      de.style.scrollBehavior = 'auto';
      if (b) b.style.scrollBehavior = 'auto';
      return function () {
        de.style.scrollBehavior = oldDe;
        if (b) b.style.scrollBehavior = oldB;
      };
    } else {
      const old = target.style.scrollBehavior;
      target.style.scrollBehavior = 'auto';
      return function () {
        target.style.scrollBehavior = old;
      };
    }
  }

  // ---------- 创建界面 ----------
  function createUI() {
    host = document.createElement('div');
    host.id = 'auto-scroll-panel-host';
    // 把 pointer-events 改成 auto，并移到左下角（或者保留右上角，但建议移开 PDF 的默认控件区）
    host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;pointer-events:auto;';
    shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = `
      <style>
        .panel {
          width: 320px;
          background: #fff;
          color: #222;
          border: 1px solid #ccc;
          border-radius: 8px;
          box-shadow: 0 8px 24px rgba(0,0,0,.2);
          font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          overflow: hidden;
          pointer-events: auto;
          position: relative;   /* 创建独立的层叠上下文 */
          z-index: 99999;       /* 内部最高层 */
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 12px;
          background: #f5f5f5;
          border-bottom: 1px solid #ddd;
          font-weight: 600;
          cursor: move;
          user-select: none;
        }
        .header .close {
          border: none;
          background: transparent;
          font-size: 20px;
          line-height: 1;
          cursor: pointer;
          color: #666;
          padding: 0 4px;
        }
        .header .close:hover { color: #000; }
        .body {
          padding: 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .row {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        button {
          padding: 6px 10px;
          border: 1px solid #ccc;
          border-radius: 6px;
          background: #fff;
          cursor: pointer;
          font: inherit;
          color: #222;
        }
        button:hover:not(:disabled) { background: #f0f0f0; }
        button:disabled { opacity: .5; cursor: not-allowed; }
        button.primary { background: #1677ff; border-color: #1677ff; color: #fff; }
        button.primary:hover:not(:disabled) { background: #4096ff; }
        button.manual { background: #52c41a; border-color: #52c41a; color: #fff; }
        button.manual:hover:not(:disabled) { background: #73d13d; }
        input[type=number] {
          width: 70px;
          padding: 4px 6px;
          border: 1px solid #ccc;
          border-radius: 4px;
          font: inherit;
        }
        label { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
        .target-info {
          font-size: 12px;
          color: #666;
          word-break: break-all;
          max-height: 3.6em;
          overflow: auto;
          flex: 1;
          min-width: 120px;
        }
        .hint { font-size: 11px; color: #999; }
        .floating-stop {
          position: fixed;
          right: 20px;
          top: 50%;
          transform: translateY(-50%);
          padding: 10px 16px;
          border: none;
          border-radius: 20px;
          background: #ff4d4f;
          color: #fff;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          box-shadow: 0 4px 14px rgba(0,0,0,.25);
          pointer-events: auto;
          display: none;
        }
        .floating-stop:hover { background: #ff7875; }
        .manual-hint, .suspend-hint {
          position: fixed;
          left: 50%;
          bottom: 20px;
          transform: translateX(-50%);
          padding: 8px 16px;
          border-radius: 16px;
          background: rgba(0,0,0,.78);
          color: #fff;
          font-size: 12px;
          white-space: nowrap;
          pointer-events: none;
          display: none;
          z-index: 1;
        }
        .suspend-hint {
          background: rgba(180,96,0,.9);
          font-weight: 600;
          z-index: 2;
        }
      </style>
      <div class="panel" style="display:none;">
        <div class="header">
          <span>自动翻页</span>
          <button class="close" title="关闭">×</button>
        </div>
        <div class="body">
          <div class="row">
            <button class="select">选择滚动元素</button>
            <span class="target-info">默认：窗口</span>
          </div>
          <div class="row">
            <label>间隔(秒) <input class="interval" type="number" value="${DEFAULT_INTERVAL}" min="0.1" step="0.1"></label>
            <label>步长(px) <input class="step" type="number" value="${DEFAULT_STEP}" min="1" step="1"></label>
          </div>
          <div class="row">
            <button class="start primary">开始</button>
            <button class="manual" title="手动模式：左键下翻，右键上翻，Esc 退出">手动控制</button>
            <button class="stop" disabled>停止</button>
          </div>
          <div class="hint">${DEFAULT_HINT}</div>
        </div>
      </div>
      <button class="floating-stop" title="停止自动翻页">■ 停止</button>
      <div class="manual-hint">手动模式：左键 ↓ 下翻　右键 ↑ 上翻　Alt 临时退出　Esc 退出</div>
      <div class="suspend-hint">已临时退出：按 Alt 恢复</div>
    `;
    document.documentElement.appendChild(host);

    highlight = document.createElement('div');
    highlight.id = 'auto-scroll-highlight';
    highlight.style.cssText = [
      'position:fixed',
      'display:none',
      'pointer-events:none',
      'z-index:2147483646',
      'box-sizing:border-box',
      'border:2px solid #1677ff',
      'background:rgba(22,119,255,.15)',
      'border-radius:2px',
      'margin:0',
      'padding:0'
    ].join(';');
    document.documentElement.appendChild(highlight);

    panel = shadow.querySelector('.panel');
    floatingStop = shadow.querySelector('.floating-stop');
    manualHint = shadow.querySelector('.manual-hint');
    suspendHint = shadow.querySelector('.suspend-hint');
    selectBtn = shadow.querySelector('.select');
    startBtn = shadow.querySelector('.start');
    manualBtn = shadow.querySelector('.manual');
    stopBtn = shadow.querySelector('.stop');
    closeBtn = shadow.querySelector('.close');
    intervalInput = shadow.querySelector('.interval');
    stepInput = shadow.querySelector('.step');
    targetInfo = shadow.querySelector('.target-info');
    hintEl = shadow.querySelector('.hint');

    closeBtn.addEventListener('click', function () {
      setPanelVisible(false);
      if (selectMode) stopSelectMode();
    });

    selectBtn.addEventListener('click', function () {
      if (selectMode) stopSelectMode();
      else startSelectMode();
    });

    startBtn.addEventListener('click', startScrolling);
    manualBtn.addEventListener('click', enterManualMode);
    stopBtn.addEventListener('click', function () { stopScrolling(); });

    floatingStop.addEventListener('click', function () {
      stopScrolling();
    });

    const header = shadow.querySelector('.header');
    header.addEventListener('mousedown', function (e) {
      if (e.target.closest('button')) return;
      const rect = host.getBoundingClientRect();
      dragging = true;
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      host.style.right = 'auto';
      host.style.left = rect.left + 'px';
      host.style.top = rect.top + 'px';
      document.addEventListener('mousemove', onDragMove, true);
      document.addEventListener('mouseup', onDragEnd, true);
      e.preventDefault();
    });

    updateTargetInfo();
    setPanelVisible(false);
  }

  function onDragMove(e) {
    if (!dragging) return;
    const w = host.offsetWidth || 300;
    const h = host.offsetHeight || 200;
    const left = Math.max(0, Math.min(window.innerWidth - w, e.clientX - dragOffsetX));
    const top = Math.max(0, Math.min(window.innerHeight - h, e.clientY - dragOffsetY));
    host.style.left = left + 'px';
    host.style.top = top + 'px';
    e.preventDefault();
  }

  function onDragEnd() {
    dragging = false;
    document.removeEventListener('mousemove', onDragMove, true);
    document.removeEventListener('mouseup', onDragEnd, true);
  }

  // ---------- 选择元素 ----------
  function startSelectMode() {
    if (selectMode) return;
    if (manualMode) exitManualMode({ showPanel: false });
    stopScrolling({ updateHint: false, showPanel: false });
    selectMode = true;
    selectBtn.textContent = '取消选择';
    setHint('点击页面选择滚动容器，Esc 取消');
    highlight.style.display = 'none';
    document.addEventListener('mousemove', onMouseMoveSelect, true);
    document.addEventListener('click', onClickSelect, true);
    window.addEventListener('keydown', onSelectKeyDown, true);
  }

  function stopSelectMode() {
    if (!selectMode) return;
    selectMode = false;
    if (selectBtn) selectBtn.textContent = '选择滚动元素';
    setHint(DEFAULT_HINT);
    if (highlight) highlight.style.display = 'none';
    document.removeEventListener('mousemove', onMouseMoveSelect, true);
    document.removeEventListener('click', onClickSelect, true);
    window.removeEventListener('keydown', onSelectKeyDown, true);
  }

  function onMouseMoveSelect(e) {
    if (!selectMode) return;
    if (e.composedPath().includes(host)) {
      highlight.style.display = 'none';
      return;
    }
    const el = e.target;
    if (!(el instanceof Element)) return;
    if (el === highlight) return;
    const rect = el.getBoundingClientRect();
    highlight.style.display = 'block';
    highlight.style.left = rect.left + 'px';
    highlight.style.top = rect.top + 'px';
    highlight.style.width = rect.width + 'px';
    highlight.style.height = rect.height + 'px';
  }

  function onClickSelect(e) {
    if (!selectMode) return;
    if (e.composedPath().includes(host)) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.target;
    if (!(el instanceof Element)) return;
    stopSelectMode();
    selectElement(el);
  }

  function onSelectKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      stopSelectMode();
    }
  }

  function selectElement(el) {
    selectedElement = el;
    scrollTarget = resolveScrollTarget(el);
    updateTargetInfo();
    setHint('已选择元素。设置参数后点击开始。');
  }

  // ---------- 自动滚动控制 ----------
  function clearTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (restoreScrollBehavior) {
      try { restoreScrollBehavior(); } catch (e) { /* ignore */ }
      restoreScrollBehavior = null;
    }
  }

  function startScrolling() {
    if (selectMode) stopSelectMode();
    if (manualMode) exitManualMode({ showPanel: false });
    clearTemporaryExit();
    clearTimer();

    let intervalSec = parseFloat(intervalInput.value);
    if (!isFinite(intervalSec) || intervalSec <= 0) intervalSec = DEFAULT_INTERVAL;
    intervalInput.value = intervalSec;
    const stepPx = getStepPx();

    ensureTarget();

    const finalTarget = scrollTarget;
    restoreScrollBehavior = makeInstant(finalTarget);

    const intervalMs = Math.max(50, intervalSec * 1000);
    timer = setInterval(function () {
      if (isSuspended) return;
      if (finalTarget === window) {
        window.scrollBy(0, stepPx);
      } else {
        if (!document.contains(finalTarget)) {
          stopScrolling();
          setHint('滚动元素已从页面移除，已停止');
          return;
        }
        finalTarget.scrollTop += stepPx;
      }
    }, intervalMs);

    isRunning = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    setHint(`运行中：每 ${intervalSec} 秒滚动 ${stepPx}px`);
    setPanelVisible(false);
    updateFloatingStop();
  }

  function stopScrolling(opts) {
    const options = opts || {};
    const updateHint = options.updateHint !== false;
    const showPanel = options.showPanel !== false;

    clearTemporaryExit();
    clearTimer();
    isRunning = false;
    if (startBtn) startBtn.disabled = false;
    if (stopBtn) stopBtn.disabled = true;

    if (showPanel) {
      setPanelVisible(true);
    } else {
      updateFloatingStop();
    }
    if (updateHint) setHint(DEFAULT_HINT);
  }

  // ---------- 手动模式 ----------
  function enterManualMode() {
    if (selectMode) stopSelectMode();
    stopScrolling({ showPanel: false, updateHint: false });
    ensureTarget();
    getStepPx();
    manualMode = true;
    setPanelVisible(false);
    updateManualHint();
    // 用 window + capture，尽量早于页面自身监听器
    window.addEventListener('mousedown', onManualMouseDown, true);
    window.addEventListener('contextmenu', onManualContextMenu, true);
    window.addEventListener('click', onManualClick, true);
    window.addEventListener('auxclick', onManualAuxClick, true);
    window.addEventListener('keydown', onManualKeyDown, true);
  }

  function exitManualMode(opts) {
    if (!manualMode) return;
    const options = opts || {};
    const showPanel = options.showPanel !== false;
    manualMode = false;
    clearTemporaryExit();
    updateManualHint();
    window.removeEventListener('mousedown', onManualMouseDown, true);
    window.removeEventListener('contextmenu', onManualContextMenu, true);
    window.removeEventListener('click', onManualClick, true);
    window.removeEventListener('auxclick', onManualAuxClick, true);
    window.removeEventListener('keydown', onManualKeyDown, true);
    if (showPanel) {
      setPanelVisible(true);
      setHint(DEFAULT_HINT);
    }
  }

  function isEventFromHost(e) {
    try {
      return e.composedPath().includes(host);
    } catch (err) {
      return host.contains(e.target);
    }
  }

  function onManualMouseDown(e) {
    if (!manualMode || isSuspended) return;
    if (isEventFromHost(e)) return;
    if (e.button === 0) {
      e.preventDefault();
      e.stopImmediatePropagation();
      scrollByDelta(getStepPx());
    } else if (e.button === 2) {
      e.preventDefault();
      e.stopImmediatePropagation();
      scrollByDelta(-getStepPx());
    } else if (e.button === 1) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }

  function onManualContextMenu(e) {
    if (!manualMode || isSuspended) return;
    if (isEventFromHost(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onManualClick(e) {
    if (!manualMode || isSuspended) return;
    if (isEventFromHost(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onManualAuxClick(e) {
    if (!manualMode || isSuspended) return;
    if (isEventFromHost(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onManualKeyDown(e) {
    if (!manualMode || isSuspended) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      exitManualMode();
    }
  }

  // ---------- 面板显示/快捷键 ----------
  function togglePanel() {
    setPanelVisible(!panelVisible);
  }

  function isAltKey(e) {
    return e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
  }

  function onGlobalKeyDown(e) {
    if (e.repeat) return;

    // 在 Alt 松开时切换，避免与 Alt+Shift+S 等组合键冲突。
    if (isAltKey(e)) {
      altKeyDown = true;
      altUsedInCombo = e.shiftKey || e.ctrlKey || e.metaKey;
      if (isRunning || manualMode || isSuspended) e.preventDefault();
      return;
    }
    if (altKeyDown || e.altKey) altUsedInCombo = true;

    if (e.altKey && e.shiftKey && e.code === SHORTCUT_CODE) {
      e.preventDefault();
      if (selectMode) stopSelectMode();
      if (manualMode) {
        exitManualMode();
        return;
      }
      const willShow = !panelVisible;
      togglePanel();
      if (willShow && !selectedElement) {
          startSelectMode();
      }
    }
  }

function onGlobalKeyUp(e) {
  if (!isAltKey(e)) return;

  const cleanAlt = altKeyDown && !altUsedInCombo;

  const shouldToggleSuspend = cleanAlt && (isRunning || manualMode || isSuspended);

  const shouldEnterManual =
    cleanAlt &&
    !isRunning &&
    !manualMode &&
    !selectMode &&
    !isSuspended &&
    panelVisible &&
    selectedElement &&
    document.contains(selectedElement);

  altKeyDown = false;
  altUsedInCombo = false;

  if (shouldEnterManual) {
    e.preventDefault();
    e.stopImmediatePropagation();
    enterManualMode();
    return;
  }

  if (!shouldToggleSuspend) return;

  e.preventDefault();
  e.stopImmediatePropagation();
  toggleTemporaryExit();
}

  function onWindowBlur() {
    altKeyDown = false;
    altUsedInCombo = false;
  }

  // ---------- 初始化 ----------
  createUI();
  window.addEventListener('keydown', onGlobalKeyDown, true);
  window.addEventListener('keyup', onGlobalKeyUp, true);
  window.addEventListener('blur', onWindowBlur);
})();
