(function () {
  const CLIENT_ID = 'cli_' + Math.random().toString(36).slice(2, 10);
  const LOCAL_CACHE_KEY = 'notesketch_local_cache_v1';
  const THEME_KEY = 'notesketch_theme_v1';
  const SPLIT_RATIO_KEY = 'notesketch_split_pct_v1';

  const state = {
    notes: [],
    activeNoteId: null,
    searchQuery: '',
    lastHighlightColor: 'yellow',
    saveTimer: null,
    saving: false,
    savedRange: null
  };

  // DOM references
  const el = {
    sidebar: document.getElementById('sidebar'),
    toggleSidebarBtn: document.getElementById('toggle-sidebar-btn'),
    newNoteBtn: document.getElementById('new-note-btn'),
    searchInput: document.getElementById('search-input'),
    noteList: document.getElementById('note-list'),
    courseInput: document.getElementById('course-input'),
    titleInput: document.getElementById('title-input'),
    stage: document.getElementById('stage'),
    modeBtns: Array.from(document.querySelectorAll('.mode-btn')),
    saveStatus: document.getElementById('save-status'),
    saveStatusLabel: document.querySelector('#save-status .status-label'),
    highlightsDrawerBtn: document.getElementById('highlights-drawer-btn'),
    highlightsCount: document.getElementById('highlights-count'),
    highlightsDrawer: document.getElementById('highlights-drawer'),
    closeDrawerBtn: document.getElementById('close-drawer-btn'),
    highlightsList: document.getElementById('highlights-list'),
    slidesDrawerBtn: document.getElementById('slides-drawer-btn'),
    slidesCount: document.getElementById('slides-count'),
    slidesDrawer: document.getElementById('slides-drawer'),
    closeSlidesBtn: document.getElementById('close-slides-btn'),
    importPdfBtn: document.getElementById('import-pdf-btn'),
    pdfFileInput: document.getElementById('pdf-file-input'),
    slidesList: document.getElementById('slides-list'),
    quizDrawerBtn: document.getElementById('quiz-drawer-btn'),
    quizCount: document.getElementById('quiz-count'),
    quizDrawer: document.getElementById('quiz-drawer'),
    closeQuizBtn: document.getElementById('close-quiz-btn'),
    quizProgress: document.getElementById('quiz-progress'),
    addFlashcardBtn: document.getElementById('add-flashcard-btn'),
    quizList: document.getElementById('quiz-list'),
    themeToggleBtn: document.getElementById('theme-toggle-btn'),
    themeIconMoon: document.getElementById('theme-icon-moon'),
    themeIconSun: document.getElementById('theme-icon-sun'),
    editor: document.getElementById('editor'),
    notesPane: document.getElementById('notes-pane'),
    splitResizer: document.getElementById('split-resizer'),
    whiteboardPane: document.getElementById('whiteboard-pane'),
    insertImageBtn: document.getElementById('insert-image-btn'),
    imageFileInput: document.getElementById('image-file-input'),
    insertWbSnapshotBtn: document.getElementById('insert-wb-snapshot-btn'),
    selectionPopover: document.getElementById('selection-popover'),
    popToWbBtn: document.getElementById('pop-to-wb-btn'),
    lightbox: document.getElementById('lightbox'),
    lightboxImg: document.getElementById('lightbox-img'),
    toast: document.getElementById('toast'),
    // Whiteboard UI
    wbCanvas: document.getElementById('wb-canvas'),
    wbTextInput: document.getElementById('wb-text-input'),
    wbTools: Array.from(document.querySelectorAll('.wb-tool')),
    wbColors: Array.from(document.querySelectorAll('.wb-color')),
    wbWidths: Array.from(document.querySelectorAll('.wb-width')),
    wbAddLatexBtn: document.getElementById('wb-add-latex-btn'),
    wbAddImageBtn: document.getElementById('wb-add-image-btn'),
    wbImageInput: document.getElementById('wb-image-input'),
    wbStepBar: document.getElementById('wb-step-bar'),
    wbStepPrev: document.getElementById('wb-step-prev'),
    wbStepPlay: document.getElementById('wb-step-play'),
    wbStepNext: document.getElementById('wb-step-next'),
    wbStepLabel: document.getElementById('wb-step-label'),
    wbStepAll: document.getElementById('wb-step-all'),
    wbUndoBtn: document.getElementById('wb-undo-btn'),
    wbRedoBtn: document.getElementById('wb-redo-btn'),
    wbClearBtn: document.getElementById('wb-clear-btn'),
    wbSendToNotesBtn: document.getElementById('wb-send-to-notes-btn'),
    wbZoomIn: document.getElementById('wb-zoom-in'),
    wbZoomOut: document.getElementById('wb-zoom-out'),
    wbZoomLabel: document.getElementById('wb-zoom-label'),
    wbFitBtn: document.getElementById('wb-fit-btn'),
    wbExportPngBtn: document.getElementById('wb-export-png-btn'),
    wbSelectionBar: document.getElementById('wb-selection-bar'),
    wbSelectionCount: document.getElementById('wb-selection-count'),
    wbAlignGroup: document.getElementById('wb-align-group'),
    wbAlignBtns: Array.from(document.querySelectorAll('#wb-align-group [data-align]')),
    wbSelGroup: document.getElementById('wb-sel-group'),
    wbSelUngroup: document.getElementById('wb-sel-ungroup'),
    wbSelDup: document.getElementById('wb-sel-dup'),
    wbSelFront: document.getElementById('wb-sel-front'),
    wbSelBack: document.getElementById('wb-sel-back'),
    wbSelDel: document.getElementById('wb-sel-del')
  };

  const wb = new window.WhiteboardEngine(el.wbCanvas, el.wbTextInput, {
    onChange: (scene) => {
      const note = getActiveNote();
      if (!note) return;
      note.whiteboard = scene;
      scheduleSave();
    },
    onZoomChange: (zoom) => {
      el.wbZoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    },
    onSelectionChange: (selState) => {
      const info = typeof selState === 'number'
        ? { count: selState, canGroup: false, canUngroup: false, canAlign: false }
        : selState;
      if (info.count > 0) {
        el.wbSelectionCount.textContent = `${info.count} selected`;
        el.wbAlignGroup.classList.toggle('hidden', !info.canAlign);
        el.wbSelGroup.classList.toggle('hidden', !info.canGroup);
        el.wbSelUngroup.classList.toggle('hidden', !info.canUngroup);
        el.wbSelectionBar.classList.remove('hidden');
      } else {
        el.wbSelectionBar.classList.add('hidden');
      }
    },
    onToolChange: (tool) => {
      el.wbTools.forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    },
    onStepsChange: ({ steps, activeStep }) => {
      if (!steps.length) {
        el.wbStepBar.classList.add('hidden');
        stopStepPlayback();
        return;
      }
      el.wbStepBar.classList.remove('hidden');
      el.wbStepLabel.textContent = activeStep === null ? `All (${steps.length})` : `Step ${activeStep}/${steps[steps.length - 1]}`;
    }
  });

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.toast.classList.add('hidden'), 2200);
  }

  function setSaveStatus(kind, label) {
    el.saveStatus.className = `save-status ${kind}`;
    el.saveStatusLabel.textContent = label;
  }

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeNoteId) || null;
  }

  // --- API & Persistence ---
  async function apiFetch(url, options = {}) {
    const headers = Object.assign({ 'X-Client-Id': CLIENT_ID }, options.headers || {});
    if (options.body && typeof options.body === 'string' && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, { ...options, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function persistLocalBackup() {
    try {
      localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify({
        activeNoteId: state.activeNoteId,
        notes: state.notes
      }));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  async function loadInitialData() {
    try {
      const data = await apiFetch('/api/notes');
      state.notes = data.notes || [];
      state.activeNoteId = data.activeNoteId || (state.notes[0] && state.notes[0].id) || null;
      persistLocalBackup();
    } catch (err) {
      const cached = localStorage.getItem(LOCAL_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        state.notes = parsed.notes || [];
        state.activeNoteId = parsed.activeNoteId || null;
        showToast('Offline cache loaded');
      }
    }

    if (!state.notes.length) {
      await createNewNote();
    } else {
      renderSidebar();
      loadActiveNoteIntoView();
    }
  }

  function syncActiveNoteFromDom() {
    const note = getActiveNote();
    if (!note) return null;
    note.title = el.titleInput.value.trim() || 'Untitled Note';
    note.course = el.courseInput.value.trim();
    note.documentHtml = el.editor.innerHTML;
    note.plainText = (el.editor.innerText || '').trim();
    note.highlights = extractHighlightsFromEditor();
    note.whiteboard = wb.getScene();
    note.updatedAt = new Date().toISOString();
    return note;
  }

  function scheduleSave() {
    syncActiveNoteFromDom();
    persistLocalBackup();
    renderSidebar();
    refreshHighlightsUI();
    setSaveStatus('saving', 'Saving...');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => flushSave(), 350);
  }

  async function flushSave() {
    const note = syncActiveNoteFromDom();
    if (!note) return;
    try {
      await apiFetch(`/api/notes/${encodeURIComponent(note.id)}`, {
        method: 'PUT',
        body: JSON.stringify(note)
      });
      setSaveStatus('saved', 'Saved');
    } catch (err) {
      setSaveStatus('error', 'Local backup');
    }
  }

  async function createNewNote() {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      await flushSave();
    }
    const payload = {
      title: 'Untitled Study Note',
      course: '',
      mode: 'notes',
      documentHtml: '<p><br></p>',
      whiteboard: { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] }
    };
    try {
      const { note } = await apiFetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      state.notes.unshift(note);
      state.activeNoteId = note.id;
    } catch (_) {
      const note = {
        id: 'note_' + Math.random().toString(36).slice(2, 10),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        plainText: '',
        highlights: [],
        ...payload
      };
      state.notes.unshift(note);
      state.activeNoteId = note.id;
    }
    persistLocalBackup();
    renderSidebar();
    loadActiveNoteIntoView();
    el.titleInput.focus();
    el.titleInput.select();
  }

  async function selectNote(noteId) {
    if (noteId === state.activeNoteId) return;
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      await flushSave();
    }
    state.activeNoteId = noteId;
    persistLocalBackup();
    renderSidebar();
    loadActiveNoteIntoView();
    apiFetch('/api/state', {
      method: 'PUT',
      body: JSON.stringify({ activeNoteId: noteId })
    }).catch(() => {});
  }

  async function deleteNote(noteId) {
    if (state.notes.length <= 1) {
      showToast('Keep at least one note');
      return;
    }
    try {
      await apiFetch(`/api/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' });
    } catch (_) {}
    state.notes = state.notes.filter((n) => n.id !== noteId);
    if (state.activeNoteId === noteId) {
      state.activeNoteId = state.notes[0].id;
      loadActiveNoteIntoView();
    }
    persistLocalBackup();
    renderSidebar();
  }

  function loadActiveNoteIntoView() {
    const note = getActiveNote();
    if (!note) return;
    el.titleInput.value = note.title === 'Untitled Note' ? '' : (note.title || '');
    el.courseInput.value = note.course || '';
    el.editor.innerHTML = note.documentHtml || '<p><br></p>';
    wb.loadScene(note.whiteboard || { viewport: { x: 0, y: 0, zoom: 1 }, elements: [] });
    setMode(note.mode || 'notes', false);
    refreshHighlightsUI();
    refreshSlidesUI();
    refreshQuizUI();
    setSaveStatus('saved', 'Saved');
  }

  let stepPlayTimer = null;
  function stopStepPlayback() {
    if (stepPlayTimer) {
      clearInterval(stepPlayTimer);
      stepPlayTimer = null;
      el.wbStepPlay.textContent = '\u25B6 Play';
    }
  }

  function stepAdvance(delta) {
    const steps = wb.getAvailableSteps();
    if (!steps.length) return;
    if (wb.activeStep === null) {
      wb.setActiveStep(delta > 0 ? steps[0] : steps[steps.length - 1]);
      return;
    }
    const idx = steps.indexOf(wb.activeStep);
    const nextIdx = idx + delta;
    if (nextIdx < 0) wb.setActiveStep(null);
    else if (nextIdx >= steps.length) wb.setActiveStep(null);
    else wb.setActiveStep(steps[nextIdx]);
  }

  function refreshSlidesUI() {
    const note = getActiveNote();
    const slides = (note && Array.isArray(note.slides)) ? note.slides : [];
    el.slidesCount.textContent = String(slides.length);
    el.slidesList.innerHTML = '';
    if (!slides.length) {
      const p = document.createElement('p');
      p.className = 'drawer-sub';
      p.textContent = 'No PDF slides attached yet. Import a PDF or ask Claude to import slides.';
      el.slidesList.appendChild(p);
      return;
    }
    for (const slide of slides) {
      const card = document.createElement('div');
      card.className = 'slide-card';

      const head = document.createElement('div');
      head.className = 'slide-card-head';
      head.innerHTML = `<span>Page ${slide.pageNumber}</span><span style="color:var(--text-muted);font-weight:400">${slide.sourceName || ''}</span>`;

      const img = document.createElement('img');
      img.src = slide.imageUrl;
      img.alt = slide.title || `Slide ${slide.pageNumber}`;
      img.addEventListener('click', () => {
        el.lightboxImg.src = slide.imageUrl;
        el.lightbox.classList.remove('hidden');
      });

      const actions = document.createElement('div');
      actions.className = 'slide-card-actions';

      const toWb = document.createElement('button');
      toWb.className = 'btn btn-sm';
      toWb.textContent = '\u2192 Whiteboard';
      toWb.addEventListener('click', () => {
        wb.addImage(slide.imageUrl, { caption: slide.title });
        const cur = getActiveNote();
        if (cur && cur.mode === 'notes') setMode('split');
        showToast(`Slide ${slide.pageNumber} sent to Whiteboard`);
      });

      const toNote = document.createElement('button');
      toNote.className = 'btn btn-sm';
      toNote.textContent = '\u2192 Note';
      toNote.addEventListener('click', () => {
        insertImageIntoEditor(slide.imageUrl);
        showToast(`Slide ${slide.pageNumber} linked in Notes`);
      });

      actions.append(toWb, toNote);
      card.append(head, img, actions);
      el.slidesList.appendChild(card);
    }
  }

  function refreshQuizUI() {
    const note = getActiveNote();
    const quizzes = (note && Array.isArray(note.quizzes)) ? note.quizzes : [];
    el.quizCount.textContent = String(quizzes.length);
    el.quizList.innerHTML = '';

    const attempts = quizzes.reduce((s, q) => s + (q.attempts || 0), 0);
    const correct = quizzes.reduce((s, q) => s + (q.correctCount || 0), 0);
    const mastered = quizzes.filter((q) => (q.mastery || 0) >= 3).length;
    el.quizProgress.textContent = quizzes.length
      ? `${mastered}/${quizzes.length} mastered \u2022 ${attempts ? Math.round((correct / attempts) * 100) : 0}% accuracy`
      : 'Add flashcards or ask Claude to generate a quiz from your notes.';

    if (!quizzes.length) return;

    for (const q of quizzes) {
      const card = document.createElement('div');
      card.className = 'quiz-card';

      const qEl = document.createElement('div');
      qEl.className = 'quiz-q';
      qEl.textContent = q.question;
      card.appendChild(qEl);

      if (q.type === 'mcq' && Array.isArray(q.choices) && q.choices.length) {
        q.choices.forEach((choice, idx) => {
          const btn = document.createElement('button');
          btn.className = 'quiz-choice';
          btn.textContent = choice;
          btn.addEventListener('click', async () => {
            const isCorrect = idx === q.correctIndex;
            btn.classList.add(isCorrect ? 'correct' : 'wrong');
            await recordQuizReview(note.id, q.id, isCorrect);
            if (q.explanation) showToast(q.explanation);
          });
          card.appendChild(btn);
        });
      } else {
        const ans = document.createElement('div');
        ans.className = 'quiz-a hidden';
        ans.textContent = q.answer;

        const row = document.createElement('div');
        row.className = 'slide-card-actions';

        const flipBtn = document.createElement('button');
        flipBtn.className = 'btn btn-sm';
        flipBtn.textContent = 'Show Answer';
        flipBtn.addEventListener('click', () => {
          ans.classList.toggle('hidden');
          flipBtn.textContent = ans.classList.contains('hidden') ? 'Show Answer' : 'Hide Answer';
        });

        const gotIt = document.createElement('button');
        gotIt.className = 'btn btn-sm';
        gotIt.textContent = '\u2713 Knew it';
        gotIt.addEventListener('click', () => recordQuizReview(note.id, q.id, true));

        const missed = document.createElement('button');
        missed.className = 'btn btn-sm';
        missed.textContent = '\u21BA Review';
        missed.addEventListener('click', () => recordQuizReview(note.id, q.id, false));

        row.append(flipBtn, gotIt, missed);
        card.append(ans, row);
      }

      const meta = document.createElement('div');
      meta.className = 'quiz-meta';
      meta.innerHTML = `<span>Mastery: ${'★'.repeat(q.mastery || 0)}${'☆'.repeat(Math.max(0, 5 - (q.mastery || 0)))}</span><span>${q.attempts || 0} tries</span>`;
      card.appendChild(meta);
      el.quizList.appendChild(card);
    }
  }

  async function recordQuizReview(noteId, quizId, correct) {
    try {
      const res = await apiFetch(`/api/notes/${encodeURIComponent(noteId)}/quizzes/${encodeURIComponent(quizId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ correct })
      });
      const note = getActiveNote();
      if (note && Array.isArray(note.quizzes)) {
        const idx = note.quizzes.findIndex((item) => item.id === quizId);
        if (idx !== -1 && res.quiz) note.quizzes[idx] = res.quiz;
        refreshQuizUI();
      }
    } catch (_) {
      showToast('Failed to save progress');
    }
  }

  // --- Sidebar ---
  function formatTimeAgo(iso) {
    if (!iso) return '';
    const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  }

  function renderSidebar() {
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.notes.filter((n) => {
      if (!q) return true;
      return (
        (n.title || '').toLowerCase().includes(q) ||
        (n.course || '').toLowerCase().includes(q) ||
        (n.plainText || '').toLowerCase().includes(q)
      );
    });

    el.noteList.innerHTML = '';
    for (const note of filtered) {
      const item = document.createElement('div');
      item.className = 'note-item' + (note.id === state.activeNoteId ? ' active' : '');
      item.setAttribute('role', 'listitem');

      const main = document.createElement('div');
      main.className = 'note-item-main';

      const title = document.createElement('div');
      title.className = 'note-item-title';
      title.textContent = note.title || 'Untitled Note';

      const meta = document.createElement('div');
      meta.className = 'note-item-meta';
      if (note.course) {
        const badge = document.createElement('span');
        badge.className = 'note-item-course';
        badge.textContent = note.course;
        meta.appendChild(badge);
      }
      const time = document.createElement('span');
      time.textContent = formatTimeAgo(note.updatedAt);
      meta.appendChild(time);

      main.appendChild(title);
      main.appendChild(meta);

      const delBtn = document.createElement('button');
      delBtn.className = 'note-delete-btn';
      delBtn.title = 'Delete note';
      delBtn.textContent = '\u00d7';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteNote(note.id);
      });

      item.appendChild(main);
      item.appendChild(delBtn);
      item.addEventListener('click', () => selectNote(note.id));
      el.noteList.appendChild(item);
    }
  }

  // --- Modes (Interchangeable Notes <-> Split <-> Whiteboard) ---
  function setMode(mode, persist = true) {
    const valid = ['notes', 'split', 'whiteboard'].includes(mode) ? mode : 'notes';
    el.stage.classList.remove('mode-notes', 'mode-split', 'mode-whiteboard');
    el.stage.classList.add(`mode-${valid}`);
    el.modeBtns.forEach((btn) => {
      const active = btn.dataset.mode === valid;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    hideSelectionPopover();
    requestAnimationFrame(() => wb.resize());

    if (persist) {
      const note = getActiveNote();
      if (note && note.mode !== valid) {
        note.mode = valid;
        scheduleSave();
      }
    }
  }

  // --- Notes Editor: Formatting, Checkboxes, Highlights, Shortcuts ---
  function getAncestorBlockquote() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const node = sel.anchorNode;
    if (!node) return null;
    const elem = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!elem || !el.editor.contains(elem)) return null;
    return elem.closest('blockquote');
  }

  function exitBlockquoteToParagraph(bq) {
    if (!bq || !el.editor.contains(bq)) return;
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    bq.parentNode.insertBefore(p, bq.nextSibling);
    // If blockquote only had an empty trailing line, trim empty trailing BR/div
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(p);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    scheduleSave();
  }

  function execFormat(cmd) {
    el.editor.focus();
    if (cmd === 'h1') document.execCommand('formatBlock', false, '<h1>');
    else if (cmd === 'h2') document.execCommand('formatBlock', false, '<h2>');
    else if (cmd === 'p') document.execCommand('formatBlock', false, '<p>');
    else if (cmd === 'quote') {
      const bq = getAncestorBlockquote();
      if (bq) {
        document.execCommand('formatBlock', false, '<p>');
      } else {
        document.execCommand('formatBlock', false, '<blockquote>');
      }
    }
    else if (cmd === 'bold') document.execCommand('bold', false);
    else if (cmd === 'italic') document.execCommand('italic', false);
    else if (cmd === 'ul') document.execCommand('insertUnorderedList', false);
    else if (cmd === 'check') insertChecklistItem();
    else if (cmd === 'code') wrapSelectionInInlineTag('code');
    scheduleSave();
  }

  function insertChecklistItem(initialText = '') {
    const item = document.createElement('div');
    item.className = 'study-check-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    const span = document.createElement('span');
    span.textContent = initialText || '\u00a0';
    item.appendChild(cb);
    item.appendChild(span);

    const sel = window.getSelection();
    if (sel && sel.rangeCount && el.editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(item);
      const nextRange = document.createRange();
      nextRange.selectNodeContents(span);
      nextRange.collapse(false);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    } else {
      el.editor.appendChild(item);
    }
    scheduleSave();
  }

  function wrapSelectionInInlineTag(tagName) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!el.editor.contains(range.commonAncestorContainer)) return;
    const text = range.toString();
    if (!text) return;
    const node = document.createElement(tagName);
    node.textContent = text;
    range.deleteContents();
    range.insertNode(node);
    sel.removeAllRanges();
  }

  function applyHighlight(color) {
    const sel = window.getSelection();
    if ((!sel || sel.isCollapsed) && state.savedRange) {
      sel.removeAllRanges();
      sel.addRange(state.savedRange);
    }
    if (!sel || !sel.rangeCount || sel.isCollapsed) {
      showToast('Select text to highlight');
      return;
    }

    const range = sel.getRangeAt(0);
    if (!el.editor.contains(range.commonAncestorContainer)) return;

    if (color !== 'clear') {
      state.lastHighlightColor = color;
    }

    const textNodes = [];
    const walker = document.createTreeWalker(el.editor, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        if (node.parentElement && node.parentElement.closest('.note-image-card')) {
          return NodeFilter.FILTER_REJECT;
        }
        return range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    let cur;
    while ((cur = walker.nextNode())) textNodes.push(cur);

    for (const node of textNodes) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.nodeValue.length;
      if (start >= end) continue;

      let target = node;
      if (end < target.nodeValue.length) target.splitText(end);
      if (start > 0) target = target.splitText(start);

      const existingMark = target.parentElement && target.parentElement.closest('mark[data-hl]');
      if (color === 'clear') {
        if (existingMark) {
          unwrapMarkSlice(existingMark, target);
        }
      } else {
        if (existingMark) {
          existingMark.setAttribute('data-hl', color);
        } else {
          const mark = document.createElement('mark');
          mark.setAttribute('data-hl', color);
          target.parentNode.insertBefore(mark, target);
          mark.appendChild(target);
        }
      }
    }

    sel.removeAllRanges();
    state.savedRange = null;
    hideSelectionPopover();
    scheduleSave();
  }

  function unwrapMarkSlice(mark, textNode) {
    const parent = mark.parentNode;
    if (mark.childNodes.length === 1) {
      parent.replaceChild(textNode, mark);
    } else {
      parent.insertBefore(textNode, mark.nextSibling);
      if (!mark.textContent) mark.remove();
    }
  }

  function extractHighlightsFromEditor() {
    const marks = Array.from(el.editor.querySelectorAll('mark[data-hl]'));
    return marks
      .map((m) => ({
        color: m.getAttribute('data-hl') || 'yellow',
        text: (m.textContent || '').trim()
      }))
      .filter((h) => h.text.length > 0);
  }

  function refreshHighlightsUI() {
    const list = extractHighlightsFromEditor();
    el.highlightsCount.textContent = String(list.length);

    el.highlightsList.innerHTML = '';
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'drawer-sub';
      empty.textContent = 'No highlights yet. Select any text and pick a color (or press Ctrl+H).';
      el.highlightsList.appendChild(empty);
      return;
    }

    const labelMap = {
      yellow: 'Key Concept',
      green: 'Formula / Def',
      blue: 'Example',
      pink: 'Exam / Important'
    };

    for (const h of list) {
      const card = document.createElement('div');
      card.className = 'hl-card';
      card.dataset.hl = h.color;

      const tag = document.createElement('div');
      tag.className = 'hl-card-tag';
      tag.textContent = labelMap[h.color] || h.color;

      const body = document.createElement('div');
      body.textContent = h.text;

      card.appendChild(tag);
      card.appendChild(body);
      el.highlightsList.appendChild(card);
    }
  }

  // Selection popover
  function updateSelectionPopover() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      hideSelectionPopover();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!el.editor.contains(range.commonAncestorContainer) || !sel.toString().trim()) {
      hideSelectionPopover();
      return;
    }
    state.savedRange = range.cloneRange();
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return;

    const pop = el.selectionPopover;
    pop.classList.remove('hidden');
    const popRect = pop.getBoundingClientRect();
    const top = Math.max(58, rect.top - popRect.height - 8);
    const left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, rect.left + rect.width / 2 - popRect.width / 2));
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  }

  function hideSelectionPopover() {
    el.selectionPopover.classList.add('hidden');
  }

  // --- Image Upload, Paste & Interchangeability ---
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function uploadImageDataUrl(dataUrl) {
    try {
      const res = await apiFetch('/api/assets', {
        method: 'POST',
        body: JSON.stringify({ dataUrl })
      });
      return res.url;
    } catch (_) {
      return dataUrl;
    }
  }

  function createNoteImageCard(src) {
    const fig = document.createElement('figure');
    fig.className = 'note-image-card';
    fig.setAttribute('contenteditable', 'false');

    const img = document.createElement('img');
    img.src = src;
    img.alt = 'Study screenshot';

    const actions = document.createElement('div');
    actions.className = 'note-image-actions';

    const toWbBtn = document.createElement('button');
    toWbBtn.className = 'img-action-btn';
    toWbBtn.dataset.imgAction = 'to-wb';
    toWbBtn.textContent = '\u2192 WB';
    toWbBtn.title = 'Send image to Whiteboard';

    const sizeBtn = document.createElement('button');
    sizeBtn.className = 'img-action-btn';
    sizeBtn.dataset.imgAction = 'size';
    sizeBtn.textContent = 'Resize';
    sizeBtn.title = 'Toggle image width';

    const delBtn = document.createElement('button');
    delBtn.className = 'img-action-btn';
    delBtn.dataset.imgAction = 'delete';
    delBtn.textContent = '\u00d7';
    delBtn.title = 'Remove image';

    actions.append(toWbBtn, sizeBtn, delBtn);
    fig.append(img, actions);
    return fig;
  }

  function insertImageIntoEditor(src) {
    const card = createNoteImageCard(src);
    const spacer = document.createElement('p');
    spacer.innerHTML = '<br>';

    const sel = window.getSelection();
    if (sel && sel.rangeCount && el.editor.contains(sel.anchorNode)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(spacer);
      range.insertNode(card);
    } else {
      el.editor.appendChild(card);
      el.editor.appendChild(spacer);
    }

    const after = document.createRange();
    after.selectNodeContents(spacer);
    after.collapse(true);
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(after);
    }
    scheduleSave();
  }

  async function handleImageFiles(files, targetPane) {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue;
      const dataUrl = await fileToDataUrl(file);
      const url = await uploadImageDataUrl(dataUrl);
      if (targetPane === 'whiteboard') {
        wb.addImage(url);
        showToast('Image added to Whiteboard');
      } else {
        insertImageIntoEditor(url);
        showToast('Screenshot pasted into Notes');
      }
    }
  }

  async function insertWhiteboardSnapshotIntoNotes() {
    const dataUrl = wb.renderToDataUrl();
    if (!dataUrl) {
      showToast('Whiteboard is empty');
      return;
    }
    const url = await uploadImageDataUrl(dataUrl);
    insertImageIntoEditor(url);
    const note = getActiveNote();
    if (note && note.mode === 'whiteboard') {
      setMode('split');
    }
    showToast('Whiteboard snapshot added to Notes');
  }

  // --- Markdown-like typing shortcuts & Quote exit ---
  function handleEditorKeydown(e) {
    const bq = getAncestorBlockquote();
    if (bq) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        e.preventDefault();
        exitBlockquoteToParagraph(bq);
        return;
      }
      if (e.key === 'Enter') {
        const sel = window.getSelection();
        if (sel && sel.rangeCount && sel.isCollapsed) {
          const node = sel.anchorNode;
          const curLine = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
          const lineText = (curLine && curLine !== bq && curLine.textContent) || '';
          const bqEmpty = !bq.textContent.trim();
          const atEmptyTrailingLine = curLine && curLine !== bq && !lineText.trim() && !curLine.nextElementSibling;
          const endsWithNewline = node.nodeType === Node.TEXT_NODE && sel.anchorOffset === node.nodeValue.length && /\n$/.test(node.nodeValue);
          if (bqEmpty || atEmptyTrailingLine || endsWithNewline) {
            e.preventDefault();
            if (atEmptyTrailingLine) curLine.remove();
            if (endsWithNewline) node.nodeValue = node.nodeValue.replace(/\n$/, '');
            if (!bq.textContent.trim()) {
              const p = document.createElement('p');
              p.innerHTML = '<br>';
              bq.replaceWith(p);
              const range = document.createRange();
              range.selectNodeContents(p);
              range.collapse(true);
              sel.removeAllRanges();
              sel.addRange(range);
              scheduleSave();
            } else {
              exitBlockquoteToParagraph(bq);
            }
            return;
          }
        }
      }
      if (e.key === 'Backspace' && !bq.textContent.trim()) {
        e.preventDefault();
        document.execCommand('formatBlock', false, '<p>');
        scheduleSave();
        return;
      }
    }

    if (e.key !== ' ') return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const node = sel.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const block = node.parentElement.closest('p, div');
    if (!block || block === el.editor) return;
    const textBefore = node.nodeValue.slice(0, sel.anchorOffset);

    if (textBefore === '#' || textBefore === '##' || textBefore === '-' || textBefore === '*' || textBefore === '>' || textBefore === '[]') {
      e.preventDefault();
      node.nodeValue = node.nodeValue.slice(sel.anchorOffset);
      if (textBefore === '#') document.execCommand('formatBlock', false, '<h1>');
      else if (textBefore === '##') document.execCommand('formatBlock', false, '<h2>');
      else if (textBefore === '>') document.execCommand('formatBlock', false, '<blockquote>');
      else if (textBefore === '-' || textBefore === '*') document.execCommand('insertUnorderedList', false);
      else if (textBefore === '[]') {
        const rest = block.textContent;
        block.remove();
        insertChecklistItem(rest);
      }
      scheduleSave();
    }
  }

  // --- Theme ---
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
    const isDark = theme === 'dark';
    el.themeIconMoon.classList.toggle('hidden', isDark);
    el.themeIconSun.classList.toggle('hidden', !isDark);
    wb.render();
  }

  // --- Live SSE updates (for future AI connectors) ---
  function connectLiveEvents() {
    try {
      const evtSource = new EventSource('/api/events');
      evtSource.addEventListener('update', (e) => {
        const msg = JSON.parse(e.data);
        if (msg.sourceClientId === CLIENT_ID) return;

        if (msg.event === 'note_created' && msg.payload && msg.payload.note) {
          state.notes.unshift(msg.payload.note);
          state.activeNoteId = msg.payload.note.id;
          renderSidebar();
          loadActiveNoteIntoView();
          showToast('New note created via connector');
        } else if (msg.event === 'note_updated' && msg.payload && msg.payload.note) {
          const updated = msg.payload.note;
          const idx = state.notes.findIndex((n) => n.id === updated.id);
          if (idx !== -1) state.notes[idx] = updated;
          else state.notes.unshift(updated);
          renderSidebar();
          if (updated.id === state.activeNoteId) {
            loadActiveNoteIntoView();
            showToast('Updated via external connector');
          }
        } else if (msg.event === 'note_deleted' && msg.payload) {
          state.notes = state.notes.filter((n) => n.id !== msg.payload.id);
          if (state.activeNoteId === msg.payload.id && state.notes[0]) {
            state.activeNoteId = state.notes[0].id;
            loadActiveNoteIntoView();
          }
          renderSidebar();
        }
      });
    } catch (_) {}
  }

  // --- Event Listeners ---
  function bindEvents() {
    el.toggleSidebarBtn.addEventListener('click', () => {
      el.sidebar.classList.toggle('collapsed');
      setTimeout(() => wb.resize(), 200);
    });

    el.newNoteBtn.addEventListener('click', createNewNote);

    el.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderSidebar();
    });

    el.titleInput.addEventListener('input', scheduleSave);
    el.courseInput.addEventListener('input', scheduleSave);

    el.modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => setMode(btn.dataset.mode));
    });

    // Resizable split pane
    function applySplitPct(pct) {
      const clamped = Math.max(20, Math.min(80, Number(pct) || 50));
      el.stage.style.setProperty('--split-notes-pct', `${clamped}%`);
      localStorage.setItem(SPLIT_RATIO_KEY, String(clamped));
      wb.resize();
    }
    const savedSplit = localStorage.getItem(SPLIT_RATIO_KEY);
    if (savedSplit) applySplitPct(savedSplit);

    let splitDragging = false;
    el.splitResizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      splitDragging = true;
      el.splitResizer.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
    });
    window.addEventListener('pointermove', (e) => {
      if (!splitDragging) return;
      const rect = el.stage.getBoundingClientRect();
      if (!rect.width) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      applySplitPct(pct);
    });
    window.addEventListener('pointerup', () => {
      if (!splitDragging) return;
      splitDragging = false;
      el.splitResizer.classList.remove('dragging');
      document.body.style.cursor = '';
      wb.resize();
    });
    el.splitResizer.addEventListener('dblclick', () => applySplitPct(50));

    el.themeToggleBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });

    el.highlightsDrawerBtn.addEventListener('click', () => {
      el.slidesDrawer.classList.add('hidden');
      el.quizDrawer.classList.add('hidden');
      el.highlightsDrawer.classList.toggle('hidden');
      refreshHighlightsUI();
    });
    el.closeDrawerBtn.addEventListener('click', () => {
      el.highlightsDrawer.classList.add('hidden');
    });

    el.slidesDrawerBtn.addEventListener('click', () => {
      el.highlightsDrawer.classList.add('hidden');
      el.quizDrawer.classList.add('hidden');
      el.slidesDrawer.classList.toggle('hidden');
      refreshSlidesUI();
    });
    el.closeSlidesBtn.addEventListener('click', () => el.slidesDrawer.classList.add('hidden'));
    el.importPdfBtn.addEventListener('click', () => el.pdfFileInput.click());
    el.pdfFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const note = getActiveNote();
      if (!note) return;
      showToast('Importing PDF slides...');
      try {
        const dataUrl = await fileToDataUrl(file);
        await apiFetch(`/api/notes/${encodeURIComponent(note.id)}/slides/import-pdf`, {
          method: 'POST',
          body: JSON.stringify({ dataUrl, title: file.name })
        });
        const fresh = await apiFetch(`/api/notes/${encodeURIComponent(note.id)}`);
        const idx = state.notes.findIndex((n) => n.id === note.id);
        if (idx !== -1) state.notes[idx] = fresh.note;
        refreshSlidesUI();
        showToast(`Imported ${fresh.note.slides.length} slides`);
      } catch (err) {
        showToast('PDF import failed');
      }
    });

    el.quizDrawerBtn.addEventListener('click', () => {
      el.highlightsDrawer.classList.add('hidden');
      el.slidesDrawer.classList.add('hidden');
      el.quizDrawer.classList.toggle('hidden');
      refreshQuizUI();
    });
    el.closeQuizBtn.addEventListener('click', () => el.quizDrawer.classList.add('hidden'));
    el.addFlashcardBtn.addEventListener('click', async () => {
      const note = getActiveNote();
      if (!note) return;
      const question = prompt('Flashcard Question:');
      if (!question || !question.trim()) return;
      const answer = prompt('Answer:');
      if (!answer || !answer.trim()) return;
      try {
        await apiFetch(`/api/notes/${encodeURIComponent(note.id)}/quizzes`, {
          method: 'POST',
          body: JSON.stringify({ item: { type: 'flashcard', question: question.trim(), answer: answer.trim() } })
        });
        const fresh = await apiFetch(`/api/notes/${encodeURIComponent(note.id)}`);
        const idx = state.notes.findIndex((n) => n.id === note.id);
        if (idx !== -1) state.notes[idx] = fresh.note;
        refreshQuizUI();
        showToast('Flashcard added');
      } catch (_) {
        showToast('Could not add flashcard');
      }
    });

    // Notes toolbar
    document.querySelectorAll('.notes-toolbar [data-cmd]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        execFormat(btn.dataset.cmd);
      });
    });

    document.querySelectorAll('.notes-toolbar [data-hl]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyHighlight(btn.dataset.hl);
      });
    });

    // Floating selection popover
    document.querySelectorAll('#selection-popover [data-pop-hl]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applyHighlight(btn.dataset.popHl);
      });
    });
    document.querySelectorAll('#selection-popover [data-pop-cmd]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        execFormat(btn.dataset.popCmd);
        hideSelectionPopover();
      });
    });
    el.popToWbBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const sel = window.getSelection();
      const text = (sel ? sel.toString() : '').trim();
      if (text) {
        wb.addTextCard(text);
        const note = getActiveNote();
        if (note && note.mode === 'notes') setMode('split');
        showToast('Sent selection to Whiteboard');
      }
      hideSelectionPopover();
    });

    // Editor events
    el.editor.addEventListener('input', scheduleSave);
    el.editor.addEventListener('keydown', handleEditorKeydown);
    el.editor.addEventListener('mouseup', () => setTimeout(updateSelectionPopover, 10));
    el.editor.addEventListener('keyup', () => setTimeout(updateSelectionPopover, 10));

    el.editor.addEventListener('change', (e) => {
      if (e.target && e.target.type === 'checkbox') {
        if (e.target.checked) e.target.setAttribute('checked', '');
        else e.target.removeAttribute('checked');
        scheduleSave();
      }
    });

    el.editor.addEventListener('click', (e) => {
      const actionBtn = e.target.closest('[data-img-action]');
      if (actionBtn) {
        e.preventDefault();
        const card = actionBtn.closest('.note-image-card');
        const img = card && card.querySelector('img');
        const action = actionBtn.dataset.imgAction;
        if (action === 'delete' && card) {
          card.remove();
          scheduleSave();
        } else if (action === 'size' && card) {
          const curW = card.style.width;
          card.style.width = curW === '55%' ? '100%' : '55%';
          scheduleSave();
        } else if (action === 'to-wb' && img) {
          wb.addImage(img.src);
          const note = getActiveNote();
          if (note && note.mode === 'notes') setMode('split');
          showToast('Image sent to Whiteboard');
        }
        return;
      }

      if (e.target.tagName === 'IMG' && e.target.closest('.note-image-card')) {
        el.lightboxImg.src = e.target.src;
        el.lightbox.classList.remove('hidden');
      }
    });

    el.lightbox.addEventListener('click', () => el.lightbox.classList.add('hidden'));

    // Insert image buttons
    el.insertImageBtn.addEventListener('click', () => el.imageFileInput.click());
    el.imageFileInput.addEventListener('change', (e) => {
      if (e.target.files.length) handleImageFiles(e.target.files, 'notes');
      e.target.value = '';
    });
    el.insertWbSnapshotBtn.addEventListener('click', insertWhiteboardSnapshotIntoNotes);

    // Drag-and-drop images
    el.notesPane.addEventListener('dragover', (e) => e.preventDefault());
    el.notesPane.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        e.preventDefault();
        handleImageFiles(e.dataTransfer.files, 'notes');
      }
    });
    el.whiteboardPane.addEventListener('dragover', (e) => e.preventDefault());
    el.whiteboardPane.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        e.preventDefault();
        handleImageFiles(e.dataTransfer.files, 'whiteboard');
      }
    });

    // Global paste (screenshots!)
    document.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      const imageFiles = [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (!imageFiles.length) return;
      wb.cancelPendingInternalPaste();
      e.preventDefault();
      const note = getActiveNote();
      const mode = note ? note.mode : 'notes';
      const target = mode === 'whiteboard' || (mode === 'split' && !el.editor.contains(document.activeElement))
        ? 'whiteboard'
        : 'notes';
      handleImageFiles(imageFiles, target);
    });

    // Whiteboard toolbar controls
    el.wbTools.forEach((btn) => {
      btn.addEventListener('click', () => selectWbTool(btn.dataset.tool));
    });

    el.wbColors.forEach((btn) => {
      btn.addEventListener('click', () => {
        el.wbColors.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        wb.setColor(btn.dataset.color);
      });
    });

    el.wbWidths.forEach((btn) => {
      btn.addEventListener('click', () => {
        el.wbWidths.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        wb.setStrokeWidth(Number(btn.dataset.width));
      });
    });

    el.wbAddLatexBtn.addEventListener('click', async () => {
      const tex = prompt('Enter LaTeX equation (e.g. \\int_0^\\infty e^{-st} f(t)\\,dt):');
      if (!tex || !tex.trim()) return;
      try {
        const res = await apiFetch('/api/render/latex', {
          method: 'POST',
          body: JSON.stringify({ tex: tex.trim(), fontSize: 22 })
        });
        wb.addLatex(tex.trim(), res.width, res.height);
        showToast('Equation added');
      } catch (_) {
        showToast('Invalid LaTeX equation');
      }
    });

    el.wbStepPrev.addEventListener('click', () => { stopStepPlayback(); stepAdvance(-1); });
    el.wbStepNext.addEventListener('click', () => { stopStepPlayback(); stepAdvance(1); });
    el.wbStepAll.addEventListener('click', () => { stopStepPlayback(); wb.setActiveStep(null); });
    el.wbStepPlay.addEventListener('click', () => {
      if (stepPlayTimer) {
        stopStepPlayback();
        return;
      }
      const steps = wb.getAvailableSteps();
      if (!steps.length) return;
      if (wb.activeStep === null) wb.setActiveStep(steps[0]);
      el.wbStepPlay.textContent = '\u23F8 Pause';
      stepPlayTimer = setInterval(() => {
        const curSteps = wb.getAvailableSteps();
        const idx = curSteps.indexOf(wb.activeStep);
        if (idx === -1 || idx + 1 >= curSteps.length) {
          stopStepPlayback();
        } else {
          wb.setActiveStep(curSteps[idx + 1]);
        }
      }, 1800);
    });

    el.wbAddImageBtn.addEventListener('click', () => el.wbImageInput.click());
    el.wbImageInput.addEventListener('change', (e) => {
      if (e.target.files.length) handleImageFiles(e.target.files, 'whiteboard');
      e.target.value = '';
    });

    el.wbAlignBtns.forEach((btn) => {
      btn.addEventListener('click', () => wb.alignSelected(btn.dataset.align));
    });
    el.wbSelGroup.addEventListener('click', () => wb.groupSelected());
    el.wbSelUngroup.addEventListener('click', () => wb.ungroupSelected());
    el.wbSelDup.addEventListener('click', () => wb.duplicateSelected());
    el.wbSelFront.addEventListener('click', () => wb.bringToFront());
    el.wbSelBack.addEventListener('click', () => wb.sendToBack());
    el.wbSelDel.addEventListener('click', () => wb.deleteSelected());

    el.wbUndoBtn.addEventListener('click', () => wb.undo());
    el.wbRedoBtn.addEventListener('click', () => wb.redo());
    el.wbClearBtn.addEventListener('click', () => {
      if (wb.elements.length && confirm('Clear everything on this whiteboard?')) {
        wb.clear();
      }
    });
    el.wbSendToNotesBtn.addEventListener('click', insertWhiteboardSnapshotIntoNotes);
    el.wbZoomIn.addEventListener('click', () => wb.zoomBy(1.15));
    el.wbZoomOut.addEventListener('click', () => wb.zoomBy(0.87));
    el.wbFitBtn.addEventListener('click', () => wb.fitToView());
    el.wbExportPngBtn.addEventListener('click', () => {
      const url = wb.renderToDataUrl();
      if (!url) return showToast('Nothing to export yet');
      const a = document.createElement('a');
      const note = getActiveNote();
      a.href = url;
      a.download = `${(note && note.title ? note.title : 'whiteboard').replace(/[^a-z0-9-_]+/gi, '_')}.png`;
      a.click();
    });

    // Global keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const target = e.target;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (ctrl && e.key === '\\') {
        e.preventDefault();
        el.sidebar.classList.toggle('collapsed');
        setTimeout(() => wb.resize(), 200);
        return;
      }

      if (ctrl && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        const note = getActiveNote();
        const cur = note ? note.mode : 'notes';
        setMode(cur === 'notes' ? 'whiteboard' : 'notes');
        return;
      }

      if (ctrl && e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        createNewNote();
        return;
      }

      if (ctrl && e.key.toLowerCase() === 'h' && el.editor.contains(document.activeElement)) {
        e.preventDefault();
        applyHighlight(state.lastHighlightColor);
        return;
      }

      if (!typing) {
        if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          wb.undo();
          return;
        }
        if ((ctrl && e.key.toLowerCase() === 'y') || (ctrl && e.shiftKey && e.key.toLowerCase() === 'z')) {
          e.preventDefault();
          wb.redo();
          return;
        }
        const toolKeys = { v: 'select', h: 'pan', p: 'pen', m: 'highlighter', r: 'rect', o: 'ellipse', d: 'diamond', a: 'arrow', l: 'line', t: 'text', e: 'eraser' };
        const mapped = toolKeys[e.key.toLowerCase()];
        if (mapped && !ctrl && !e.altKey) {
          selectWbTool(mapped);
        }
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (!el.selectionPopover.contains(e.target) && !el.editor.contains(e.target)) {
        hideSelectionPopover();
      }
    });

    window.addEventListener('beforeunload', () => {
      if (state.saveTimer) {
        clearTimeout(state.saveTimer);
        const note = syncActiveNoteFromDom();
        if (note && navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify(note)], { type: 'application/json' });
          navigator.sendBeacon(`/api/notes/${encodeURIComponent(note.id)}/beacon`, blob);
        }
      }
    });
  }

  function selectWbTool(tool) {
    el.wbTools.forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    wb.setTool(tool);
  }

  // Expose minimal bridge for future AI / browser plugins
  window.__NOTESKETCH_APP__ = window.__NOTING_APP__ = {
    getActiveNote,
    setMode,
    whiteboard: wb,
    reload: loadInitialData
  };

  // Init
  const savedTheme = localStorage.getItem(THEME_KEY) || 'light';
  applyTheme(savedTheme);
  bindEvents();
  loadInitialData();
  connectLiveEvents();
})();
