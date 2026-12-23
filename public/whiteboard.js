(function () {
  const HANDLE_SIZE = 8;
  const GRID_STEP = 28;
  const BINDABLE_TYPES = new Set(['rect', 'ellipse', 'diamond', 'cylinder', 'cloud', 'actor', 'table', 'text', 'image', 'latex', 'code', 'chart']);

  function genId(prefix = 'el') {
    return `${prefix}_` + Math.random().toString(36).slice(2, 10);
  }

  function cloneElements(elements) {
    return JSON.parse(JSON.stringify(elements || []));
  }

  function hexToRgba(hex, alpha) {
    const clean = (hex || '#1e293b').replace('#', '');
    if (clean.length !== 6) return `rgba(30, 41, 59, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function rectsIntersect(a, b) {
    return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
  }

  function pointAlongPolyline(pts, t) {
    if (!pts.length) return { x: 0, y: 0 };
    if (pts.length === 1) return pts[0];
    let total = 0;
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      segs.push(len);
      total += len;
    }
    if (total === 0) return pts[0];
    let target = t * total;
    for (let i = 0; i < segs.length; i++) {
      if (target <= segs[i] || i === segs.length - 1) {
        const localT = segs[i] > 0 ? target / segs[i] : 0;
        return {
          x: pts[i].x + (pts[i + 1].x - pts[i].x) * localT,
          y: pts[i].y + (pts[i + 1].y - pts[i].y) * localT
        };
      }
      target -= segs[i];
    }
    return pts[pts.length - 1];
  }

  class WhiteboardEngine {
    constructor(canvas, textInput, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.textInput = textInput;
      this.callbacks = callbacks;

      this.tool = 'select';
      this.color = '#1e293b';
      this.strokeWidth = 2.5;

      this.viewport = { x: 0, y: 0, zoom: 1 };
      this.layers = [{ id: 'layer_default', name: 'Default', visible: true, locked: false }];
      this.elements = [];
      this.selectedIds = new Set();
      this.isolatedElementId = null;
      this.clipboardElements = [];

      this.undoStack = [];
      this.redoStack = [];
      this.imageCache = new Map();

      this.interaction = null;
      this.polygonDraft = null;
      this.marqueeRect = null;
      this.eraserCursor = null;
      this.snapPreview = null;
      this.alignGuides = [];
      this.spacePressed = false;
      this.editingTextId = null;
      this.editingWorldPos = null;

      this.activeStep = null; // null = show all steps; number = show <= activeStep
      this._animRaf = null;
      this._animTime = 0;

      this._bindEvents();
      this.resize();
    }

    _bindEvents() {
      window.addEventListener('resize', () => this.resize());

      window.addEventListener('keydown', (e) => {
        if (e.code === 'Space' && !this._isTypingInDom(e.target)) {
          if (this._isCanvasVisible()) e.preventDefault();
          this.spacePressed = true;
          this._updateCursor();
        }
        if (this.editingTextId || !this.textInput.classList.contains('hidden') || this._isTypingInDom(e.target)) {
          return;
        }
        if (!this._isCanvasVisible()) return;

        const ctrl = e.ctrlKey || e.metaKey;
        if (e.key === 'Escape') {
          if (this.polygonDraft) {
            this.polygonDraft = null;
            this.render();
            return;
          }
          if (this.selectedIds.size) {
            this.selectedIds.clear();
            this.isolatedElementId = null;
            this._notifySelection();
            this.render();
          }
          return;
        }

        if (e.key === 'Enter' && this.polygonDraft) {
          this._finishPolygonDraft();
          return;
        }

        if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedIds.size) {
          e.preventDefault();
          this.deleteSelected();
          return;
        }

        if (ctrl && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          this.selectAll();
          return;
        }

        if (ctrl && e.key.toLowerCase() === 'g') {
          e.preventDefault();
          if (e.shiftKey) this.ungroupSelected();
          else this.groupSelected();
          return;
        }

        if (ctrl && e.key.toLowerCase() === 'd' && this.selectedIds.size) {
          e.preventDefault();
          this.duplicateSelected();
          return;
        }

        if (ctrl && e.key.toLowerCase() === 'c' && this.selectedIds.size) {
          this.copySelected();
          return;
        }

        if (ctrl && e.key.toLowerCase() === 'v' && this.clipboardElements.length) {
          this._pendingInternalPaste = true;
          setTimeout(() => {
            if (this._pendingInternalPaste) {
              this._pendingInternalPaste = false;
              this.pasteCopied();
            }
          }, 30);
        }
      });

      window.addEventListener('keyup', (e) => {
        if (e.code === 'Space') {
          this.spacePressed = false;
          this._updateCursor();
        }
      });

      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      this.canvas.addEventListener('pointerdown', (e) => this._onPointerDown(e));
      window.addEventListener('pointermove', (e) => this._onPointerMove(e));
      window.addEventListener('pointerup', (e) => this._onPointerUp(e));
      this.canvas.addEventListener('pointerleave', () => {
        if (this.eraserCursor) {
          this.eraserCursor = null;
          this.render();
        }
      });

      this.canvas.addEventListener('dblclick', (e) => this._onDoubleClick(e));
      this.canvas.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });

      this.textInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          this._commitTextInput(false);
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this._commitTextInput(true);
        }
      });
      this.textInput.addEventListener('input', () => {
        this.textInput.style.height = 'auto';
        this.textInput.style.height = `${this.textInput.scrollHeight + 2}px`;
      });
      this.textInput.addEventListener('blur', () => {
        if (!this.textInput.classList.contains('hidden')) {
          this._commitTextInput(true);
        }
      });
    }

    cancelPendingInternalPaste() {
      this._pendingInternalPaste = false;
    }

    _isTypingInDom(target) {
      if (!target) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
    }

    _isCanvasVisible() {
      const rect = this.canvas.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = window.devicePixelRatio || 1;
      this.canvas.width = Math.floor(rect.width * dpr);
      this.canvas.height = Math.floor(rect.height * dpr);
      this.render();
    }

    loadScene(scene, preserveHistory = false) {
      const s = scene || {};
      this.viewport = s.viewport ? { ...s.viewport } : { x: 0, y: 0, zoom: 1 };
      this.layers = Array.isArray(s.layers) && s.layers.length
        ? cloneElements(s.layers)
        : [{ id: 'layer_default', name: 'Default', visible: true, locked: false }];
      this.elements = cloneElements(s.elements || []);
      this.selectedIds.clear();
      this.isolatedElementId = null;
      this.polygonDraft = null;
      if (!preserveHistory) {
        this.undoStack = [];
        this.redoStack = [];
      }
      for (const el of this.elements) {
        if (el.type === 'image' && el.src) this._ensureImage(el.src);
        if (el.type === 'latex' && el.tex) this._ensureLatexImage(el);
      }
      const steps = this.getAvailableSteps();
      if (this.activeStep !== null && !steps.length) this.activeStep = null;
      this._notifyZoom();
      this._notifySelection();
      this._notifySteps();
      this._syncAnimationLoop();
      this.render();
    }

    getScene() {
      return {
        viewport: { ...this.viewport },
        layers: cloneElements(this.layers),
        elements: cloneElements(this.elements)
      };
    }

    // --- Step Playback & Arrow Packet Animation ---
    getAvailableSteps() {
      const set = new Set();
      for (const el of this.elements) {
        if (Number.isFinite(el.step)) set.add(el.step);
      }
      return Array.from(set).sort((a, b) => a - b);
    }

    setActiveStep(stepOrNull) {
      this.activeStep = stepOrNull;
      this._notifySteps();
      this._syncAnimationLoop();
      this.render();
    }

    _isElementVisibleInStep(el) {
      if (el.layerId) {
        const layer = this.layers.find((l) => l.id === el.layerId);
        if (layer && layer.visible === false) return false;
      }
      if (this.activeStep === null) return true;
      if (!Number.isFinite(el.step)) return true;
      return el.step <= this.activeStep;
    }

    _syncAnimationLoop() {
      const hasAnim = this.elements.some(
        (el) => this._isElementVisibleInStep(el) && (el.type === 'arrow' || el.type === 'line') && (el.animate || (this.activeStep !== null && el.step === this.activeStep))
      );
      if (hasAnim && !this._animRaf) {
        const tick = (now) => {
          this._animTime = now;
          if (this._isCanvasVisible()) this.render();
          if (this.elements.some((el) => this._isElementVisibleInStep(el) && (el.type === 'arrow' || el.type === 'line') && (el.animate || (this.activeStep !== null && el.step === this.activeStep)))) {
            this._animRaf = requestAnimationFrame(tick);
          } else {
            this._animRaf = null;
          }
        };
        this._animRaf = requestAnimationFrame(tick);
      } else if (!hasAnim && this._animRaf) {
        cancelAnimationFrame(this._animRaf);
        this._animRaf = null;
      }
    }

    _notifySteps() {
      if (this.callbacks.onStepsChange) {
        this.callbacks.onStepsChange({
          steps: this.getAvailableSteps(),
          activeStep: this.activeStep
        });
      }
    }

    setTool(tool) {
      if (this.polygonDraft) this._finishPolygonDraft();
      this.tool = tool;
      if (tool !== 'select') {
        this.selectedIds.clear();
        this.isolatedElementId = null;
        this._notifySelection();
      }
      if (tool !== 'eraser') {
        this.eraserCursor = null;
      }
      this._updateCursor();
      this.render();
    }

    setColor(color) {
      this.color = color;
      if (this.selectedIds.size) {
        const editable = this.elements.filter((el) => this.selectedIds.has(el.id) && el.type !== 'image');
        if (editable.length) {
          this._pushUndo();
          for (const el of editable) {
            el.color = color;
            if (el.fill !== undefined && el.fill !== null && el.fill !== 'none') {
              el.fill = hexToRgba(color, 0.09);
            }
          }
          this.render();
          this._emitChange();
        }
      }
    }

    setStrokeWidth(width) {
      this.strokeWidth = width;
      if (this.selectedIds.size) {
        const editable = this.elements.filter(
          (el) => this.selectedIds.has(el.id) && ['pen', 'rect', 'ellipse', 'diamond', 'polygon', 'line', 'arrow'].includes(el.type)
        );
        if (editable.length) {
          this._pushUndo();
          for (const el of editable) {
            el.strokeWidth = width;
          }
          this.render();
          this._emitChange();
        }
      }
    }

    _updateCursor() {
      if (this.spacePressed || this.tool === 'pan') {
        this.canvas.style.cursor = 'grab';
      } else if (this.tool === 'select') {
        this.canvas.style.cursor = 'default';
      } else if (this.tool === 'text') {
        this.canvas.style.cursor = 'text';
      } else if (this.tool === 'eraser') {
        this.canvas.style.cursor = 'none';
      } else {
        this.canvas.style.cursor = 'crosshair';
      }
    }

    _screenToWorld(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: (clientX - rect.left - this.viewport.x) / this.viewport.zoom,
        y: (clientY - rect.top - this.viewport.y) / this.viewport.zoom
      };
    }

    _worldToScreen(wx, wy) {
      const rect = this.canvas.getBoundingClientRect();
      return {
        x: rect.left + wx * this.viewport.zoom + this.viewport.x,
        y: rect.top + wy * this.viewport.zoom + this.viewport.y
      };
    }

    _pushUndo() {
      this.undoStack.push(cloneElements(this.elements));
      if (this.undoStack.length > 75) this.undoStack.shift();
      this.redoStack = [];
    }

    undo() {
      if (!this.undoStack.length) return;
      this.redoStack.push(cloneElements(this.elements));
      this.elements = this.undoStack.pop();
      this.selectedIds.clear();
      this.isolatedElementId = null;
      this._notifySelection();
      this._notifySteps();
      this._syncAnimationLoop();
      this.render();
      this._emitChange();
    }

    redo() {
      if (!this.redoStack.length) return;
      this.undoStack.push(cloneElements(this.elements));
      this.elements = this.redoStack.pop();
      this.selectedIds.clear();
      this.isolatedElementId = null;
      this._notifySelection();
      this._notifySteps();
      this._syncAnimationLoop();
      this.render();
      this._emitChange();
    }

    // --- Selection & Grouping ---
    _getSelectionUnits() {
      const selected = this._getSelectedElements();
      const unitMap = new Map();
      for (const el of selected) {
        const key = el.groupId ? `grp:${el.groupId}` : `el:${el.id}`;
        if (!unitMap.has(key)) unitMap.set(key, []);
        unitMap.get(key).push(el);
      }
      return Array.from(unitMap.values());
    }

    getSelectionState() {
      const selected = this._getSelectedElements();
      const count = selected.length;
      const groupIds = new Set(selected.map((e) => e.groupId).filter(Boolean));
      const hasUngrouped = selected.some((e) => !e.groupId);
      const canGroup = count >= 2 && (groupIds.size > 1 || (groupIds.size === 1 && hasUngrouped) || groupIds.size === 0);
      const canUngroup = groupIds.size > 0;
      const canAlign = this._getSelectionUnits().length >= 2;
      return { count, canGroup, canUngroup, canAlign };
    }

    _expandWithGroup(el) {
      if (!el.groupId || this.isolatedElementId === el.id) return [el.id];
      return this.elements.filter((item) => item.groupId === el.groupId).map((item) => item.id);
    }

    selectAll() {
      this.selectedIds = new Set(this.elements.filter((el) => this._isElementVisibleInStep(el)).map((el) => el.id));
      this.isolatedElementId = null;
      this.tool = 'select';
      this._notifySelection();
      if (this.callbacks.onToolChange) this.callbacks.onToolChange('select');
      this.render();
    }

    groupSelected() {
      const st = this.getSelectionState();
      if (!st.canGroup) return;
      this._pushUndo();
      const newGroupId = genId('grp');
      for (const el of this.elements) {
        if (this.selectedIds.has(el.id)) el.groupId = newGroupId;
      }
      this.isolatedElementId = null;
      this._notifySelection();
      this.render();
      this._emitChange();
    }

    ungroupSelected() {
      const st = this.getSelectionState();
      if (!st.canUngroup) return;
      this._pushUndo();
      for (const el of this.elements) {
        if (this.selectedIds.has(el.id)) delete el.groupId;
      }
      this.isolatedElementId = null;
      this._notifySelection();
      this.render();
      this._emitChange();
    }

    alignSelected(mode) {
      const units = this._getSelectionUnits();
      if (units.length < 2) return;
      const gb = this._getSelectionGroupBounds();
      if (!gb) return;

      this._pushUndo();
      const movedIds = new Set();

      for (const unit of units) {
        const ub = this._getBoundsForList(unit);
        let dx = 0;
        let dy = 0;
        if (mode === 'left') dx = gb.x - ub.x;
        else if (mode === 'centerX') dx = (gb.x + gb.w / 2) - (ub.x + ub.w / 2);
        else if (mode === 'right') dx = (gb.x + gb.w) - (ub.x + ub.w);
        else if (mode === 'top') dy = gb.y - ub.y;
        else if (mode === 'centerY') dy = (gb.y + gb.h / 2) - (ub.y + ub.h / 2);
        else if (mode === 'bottom') dy = (gb.y + gb.h) - (ub.y + ub.h);

        if (dx !== 0 || dy !== 0) {
          for (const el of unit) {
            this._offsetElement(el, dx, dy);
            movedIds.add(el.id);
          }
        }
      }

      this._updateBoundConnectors(movedIds, new Set());
      this.render();
      this._emitChange();
    }

    deleteSelected() {
      if (!this.selectedIds.size) return;
      this._pushUndo();
      const deletedIds = new Set(this.selectedIds);
      this.elements = this.elements.filter((el) => !deletedIds.has(el.id));
      for (const el of this.elements) {
        if (el.startBinding && deletedIds.has(el.startBinding.elementId)) delete el.startBinding;
        if (el.endBinding && deletedIds.has(el.endBinding.elementId)) delete el.endBinding;
      }
      this.selectedIds.clear();
      this.isolatedElementId = null;
      this._notifySelection();
      this._notifySteps();
      this._syncAnimationLoop();
      this.render();
      this._emitChange();
    }

    _cloneWithFreshIdsAndBindings(items, offsetX, offsetY) {
      const idMap = new Map();
      const groupMap = new Map();
      const clones = cloneElements(items).map((el) => {
        const newId = genId('el');
        idMap.set(el.id, newId);
        el.id = newId;
        if (el.groupId) {
          if (!groupMap.has(el.groupId)) groupMap.set(el.groupId, genId('grp'));
          el.groupId = groupMap.get(el.groupId);
        }
        this._offsetElement(el, offsetX, offsetY);
        return el;
      });
      for (const el of clones) {
        if (el.startBinding) {
          if (idMap.has(el.startBinding.elementId)) el.startBinding.elementId = idMap.get(el.startBinding.elementId);
          else delete el.startBinding;
        }
        if (el.endBinding) {
          if (idMap.has(el.endBinding.elementId)) el.endBinding.elementId = idMap.get(el.endBinding.elementId);
          else delete el.endBinding;
        }
      }
      return clones;
    }

    duplicateSelected() {
      if (!this.selectedIds.size) return;
      const items = this.elements.filter((el) => this.selectedIds.has(el.id));
      if (!items.length) return;
      this._pushUndo();
      const clones = this._cloneWithFreshIdsAndBindings(items, 26, 26);
      this.elements.push(...clones);
      this.selectedIds = new Set(clones.map((c) => c.id));
      this.isolatedElementId = null;
      this._notifySelection();
      this.render();
      this._emitChange();
    }

    copySelected() {
      const items = this.elements.filter((el) => this.selectedIds.has(el.id));
      if (items.length) {
        this.clipboardElements = cloneElements(items);
      }
    }

    pasteCopied() {
      if (!this.clipboardElements.length) return;
      this._pushUndo();
      const clones = this._cloneWithFreshIdsAndBindings(this.clipboardElements, 28, 28);
      this.clipboardElements = cloneElements(clones);
      this.elements.push(...clones);
      this.selectedIds = new Set(clones.map((c) => c.id));
      this.isolatedElementId = null;
      this._notifySelection();
      this.render();
      this._emitChange();
    }

    bringToFront() {
      if (!this.selectedIds.size) return;
      this._pushUndo();
      const rest = this.elements.filter((el) => !this.selectedIds.has(el.id));
      const sel = this.elements.filter((el) => this.selectedIds.has(el.id));
      this.elements = [...rest, ...sel];
      this.render();
      this._emitChange();
    }

    sendToBack() {
      if (!this.selectedIds.size) return;
      this._pushUndo();
      const sel = this.elements.filter((el) => this.selectedIds.has(el.id));
      const rest = this.elements.filter((el) => !this.selectedIds.has(el.id));
      this.elements = [...sel, ...rest];
      this.render();
      this._emitChange();
    }

    _offsetElement(el, dx, dy) {
      if (el.type === 'pen' || el.type === 'highlighter' || el.type === 'polygon') {
        el.points = el.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      } else if (el.type === 'line' || el.type === 'arrow') {
        el.x1 += dx;
        el.y1 += dy;
        el.x2 += dx;
        el.y2 += dy;
        if (Array.isArray(el.waypoints)) {
          el.waypoints = el.waypoints.map((p) => ({ x: p.x + dx, y: p.y + dy }));
        }
      } else {
        el.x += dx;
        el.y += dy;
      }
    }

    clear() {
      if (!this.elements.length) return;
      this._pushUndo();
      this.elements = [];
      this.selectedIds.clear();
      this.isolatedElementId = null;
      this.activeStep = null;
      this._notifySelection();
      this._notifySteps();
      this._syncAnimationLoop();
      this.render();
      this._emitChange();
    }

    zoomBy(factor, centerX = null, centerY = null) {
      const rect = this.canvas.getBoundingClientRect();
      const cx = centerX !== null ? centerX - rect.left : rect.width / 2;
      const cy = centerY !== null ? centerY - rect.top : rect.height / 2;
      const prevZoom = this.viewport.zoom;
      const nextZoom = Math.max(0.2, Math.min(4, prevZoom * factor));
      const wx = (cx - this.viewport.x) / prevZoom;
      const wy = (cy - this.viewport.y) / prevZoom;
      this.viewport.zoom = nextZoom;
      this.viewport.x = cx - wx * nextZoom;
      this.viewport.y = cy - wy * nextZoom;
      this._notifyZoom();
      this.render();
      this._emitChange();
    }

    fitToView() {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (!this.elements.length) {
        this.viewport = { x: 0, y: 0, zoom: 1 };
        this._notifyZoom();
        this.render();
        return;
      }
      const b = this._getBoundsForList(this.elements);
      const pad = 56;
      const bw = Math.max(100, b.w);
      const bh = Math.max(100, b.h);
      const zoom = Math.max(0.25, Math.min(1.6, Math.min((rect.width - pad * 2) / bw, (rect.height - pad * 2) / bh)));
      this.viewport.zoom = zoom;
      this.viewport.x = (rect.width - bw * zoom) / 2 - b.x * zoom;
      this.viewport.y = (rect.height - bh * zoom) / 2 - b.y * zoom;
      this._notifyZoom();
      this.render();
      this._emitChange();
    }

    _notifyZoom() {
      if (this.callbacks.onZoomChange) this.callbacks.onZoomChange(this.viewport.zoom);
    }

    _notifySelection() {
      if (this.callbacks.onSelectionChange) this.callbacks.onSelectionChange(this.getSelectionState());
    }

    _ensureImage(src) {
      if (this.imageCache.has(src)) return this.imageCache.get(src);
      const img = new Image();
      img.onload = () => this.render();
      img.src = src;
      this.imageCache.set(src, img);
      return img;
    }

    _ensureLatexImage(el) {
      const key = `latex:${el.tex}:${el.color || '#1e293b'}:${el.fontSize || 20}`;
      if (this.imageCache.has(key)) return this.imageCache.get(key);
      const img = new Image();
      img.onload = () => this.render();
      img.src = `/api/render/latex.svg?tex=${encodeURIComponent(el.tex || '')}&color=${encodeURIComponent(el.color || '#1e293b')}&fontSize=${encodeURIComponent(el.fontSize || 20)}`;
      this.imageCache.set(key, img);
      return img;
    }

    addImage(src, opts = {}) {
      const img = new Image();
      img.onload = () => {
        this.imageCache.set(src, img);
        const rect = this.canvas.getBoundingClientRect();
        const maxW = 460;
        const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
        const w = Math.round(img.naturalWidth * scale) || 320;
        const h = Math.round(img.naturalHeight * scale) || 220;

        const cx = rect.width ? (rect.width / 2 - this.viewport.x) / this.viewport.zoom : 300;
        const cy = rect.height ? (rect.height / 2 - this.viewport.y) / this.viewport.zoom : 220;

        const el = {
          id: genId(),
          type: 'image',
          x: opts.x !== undefined ? opts.x : Math.round(cx - w / 2),
          y: opts.y !== undefined ? opts.y : Math.round(cy - h / 2),
          w,
          h,
          src,
          ...(opts.caption ? { caption: opts.caption } : {}),
          ...(opts.sourceUrl ? { sourceUrl: opts.sourceUrl } : {})
        };
        this._pushUndo();
        this.elements.push(el);
        this.selectedIds = new Set([el.id]);
        this.tool = 'select';
        if (this.callbacks.onToolChange) this.callbacks.onToolChange('select');
        this._notifySelection();
        this._updateCursor();
        this.render();
        this._emitChange();
      };
      img.src = src;
    }

    addLatex(tex, width, height) {
      const rect = this.canvas.getBoundingClientRect();
      const cx = rect.width ? (rect.width / 2 - this.viewport.x) / this.viewport.zoom : 260;
      const cy = rect.height ? (rect.height / 2 - this.viewport.y) / this.viewport.zoom : 200;
      const w = width || 180;
      const h = height || 48;
      this._pushUndo();
      const el = {
        id: genId(),
        type: 'latex',
        x: Math.round(cx - w / 2),
        y: Math.round(cy - h / 2),
        w,
        h,
        tex,
        color: this.color,
        fontSize: 22
      };
      this.elements.push(el);
      this._ensureLatexImage(el);
      this.selectedIds = new Set([el.id]);
      this.tool = 'select';
      if (this.callbacks.onToolChange) this.callbacks.onToolChange('select');
      this._notifySelection();
      this.render();
      this._emitChange();
    }

    addTextCard(rawText) {
      const text = (rawText || '').trim().slice(0, 320);
      if (!text) return;
      const rect = this.canvas.getBoundingClientRect();
      const cx = rect.width ? (rect.width / 2 - this.viewport.x) / this.viewport.zoom : 260;
      const cy = rect.height ? (rect.height / 2 - this.viewport.y) / this.viewport.zoom : 200;

      const lines = text.split(/\r?\n/);
      this.ctx.save();
      this.ctx.font = '500 16px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif';
      const maxW = Math.max(...lines.map((l) => this.ctx.measureText(l).width), 100);
      this.ctx.restore();
      const w = Math.max(160, Math.round(maxW + 32));
      const h = Math.max(58, lines.length * 24 + 26);

      this._pushUndo();
      const grp = genId('grp');
      const box = {
        id: genId(),
        type: 'rect',
        groupId: grp,
        x: Math.round(cx - w / 2),
        y: Math.round(cy - h / 2),
        w,
        h,
        color: '#2563eb',
        fill: 'rgba(37, 99, 235, 0.08)',
        strokeWidth: 2
      };
      const label = {
        id: genId(),
        type: 'text',
        groupId: grp,
        x: box.x + 14,
        y: box.y + 13,
        text,
        color: this._defaultInkColor(),
        fontSize: 16
      };
      this.elements.push(box, label);
      this.selectedIds = new Set([box.id, label.id]);
      this._notifySelection();
      this.render();
      this._emitChange();
    }

    _defaultInkColor() {
      return document.documentElement.dataset.theme === 'dark' ? '#eceef2' : '#1e293b';
    }

    // --- Sticky Connector Snapping & Binding ---
    _getCardinalPorts(target) {
      const b = this._getBounds(target);
      return [
        { side: 'top', x: b.x + b.w / 2, y: b.y },
        { side: 'right', x: b.x + b.w, y: b.y + b.h / 2 },
        { side: 'bottom', x: b.x + b.w / 2, y: b.y + b.h },
        { side: 'left', x: b.x, y: b.y + b.h / 2 }
      ];
    }

    _findSnapTarget(wx, wy, excludeId = null) {
      const portTol = 14 / this.viewport.zoom;
      const boxTol = 16 / this.viewport.zoom;

      for (let i = this.elements.length - 1; i >= 0; i--) {
        const el = this.elements[i];
        if (el.id === excludeId || !BINDABLE_TYPES.has(el.type) || !this._isElementVisibleInStep(el)) continue;

        const ports = this._getCardinalPorts(el);
        let bestPort = null;
        let bestDist = Infinity;
        for (const p of ports) {
          const d = Math.hypot(wx - p.x, wy - p.y);
          if (d <= portTol && d < bestDist) {
            bestDist = d;
            bestPort = p;
          }
        }
        if (bestPort) {
          return { target: el, binding: { elementId: el.id, side: bestPort.side }, x: bestPort.x, y: bestPort.y, ports };
        }

        const b = this._getBounds(el);
        if (wx >= b.x - boxTol && wx <= b.x + b.w + boxTol && wy >= b.y - boxTol && wy <= b.y + b.h + boxTol) {
          return { target: el, binding: { elementId: el.id, side: 'auto' }, x: b.x + b.w / 2, y: b.y + b.h / 2, ports };
        }
      }
      return null;
    }

    _resolveBindingPoint(binding, otherX, otherY) {
      if (!binding) return null;
      const target = this.elements.find((el) => el.id === binding.elementId);
      if (!target) return null;
      const b = this._getBounds(target);
      const gap = 3;

      if (binding.side === 'top') return { x: b.x + b.w / 2, y: b.y - gap };
      if (binding.side === 'right') return { x: b.x + b.w + gap, y: b.y + b.h / 2 };
      if (binding.side === 'bottom') return { x: b.x + b.w / 2, y: b.y + b.h + gap };
      if (binding.side === 'left') return { x: b.x - gap, y: b.y + b.h / 2 };

      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const dx = otherX - cx;
      const dy = otherY - cy;
      if (Math.hypot(dx, dy) < 1) return { x: cx, y: cy };

      if (target.type === 'ellipse') {
        const rx = b.w / 2 + gap;
        const ry = b.h / 2 + gap;
        const scale = 1 / Math.hypot(dx / Math.max(1, rx), dy / Math.max(1, ry));
        return { x: cx + dx * scale, y: cy + dy * scale };
      }

      const hw = b.w / 2 + gap;
      const hh = b.h / 2 + gap;
      const tx = dx !== 0 ? hw / Math.abs(dx) : Infinity;
      const ty = dy !== 0 ? hh / Math.abs(dy) : Infinity;
      const t = Math.min(tx, ty);
      return { x: cx + dx * t, y: cy + dy * t };
    }

    _updateConnectorEndpoints(el) {
      const p2RefX = el.x2;
      const p2RefY = el.y2;

      if (el.startBinding) {
        const targetEnd = el.endBinding
          ? (() => {
              const t = this.elements.find((item) => item.id === el.endBinding.elementId);
              if (!t) return { x: p2RefX, y: p2RefY };
              const b = this._getBounds(t);
              return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
            })()
          : { x: p2RefX, y: p2RefY };
        const p = this._resolveBindingPoint(el.startBinding, targetEnd.x, targetEnd.y);
        if (p) {
          el.x1 = p.x;
          el.y1 = p.y;
        } else {
          delete el.startBinding;
        }
      }

      if (el.endBinding) {
        const p = this._resolveBindingPoint(el.endBinding, el.x1, el.y1);
        if (p) {
          el.x2 = p.x;
          el.y2 = p.y;
        } else {
          delete el.endBinding;
        }
      }
    }

    _updateBoundConnectors(movedTargetIds, rigidlyMovedArrowIds) {
      for (const el of this.elements) {
        if (el.type !== 'line' && el.type !== 'arrow') continue;
        if (!el.startBinding && !el.endBinding) continue;

        const startMoved = el.startBinding && movedTargetIds.has(el.startBinding.elementId);
        const endMoved = el.endBinding && movedTargetIds.has(el.endBinding.elementId);
        if (!startMoved && !endMoved) continue;

        const bothMovedWithArrow =
          rigidlyMovedArrowIds.has(el.id) &&
          (!el.startBinding || startMoved) &&
          (!el.endBinding || endMoved);
        if (bothMovedWithArrow) continue;

        this._updateConnectorEndpoints(el);
      }
    }

    _computeSnapAndGuides(movingBounds, selectedSet) {
      const tol = 6 / this.viewport.zoom;
      const unselected = this.elements.filter((el) => !selectedSet.has(el.id) && this._isElementVisibleInStep(el));
      if (!unselected.length) return { dx: 0, dy: 0, guides: [] };

      const mX = [movingBounds.x, movingBounds.x + movingBounds.w / 2, movingBounds.x + movingBounds.w];
      const mY = [movingBounds.y, movingBounds.y + movingBounds.h / 2, movingBounds.y + movingBounds.h];

      let bestDx = 0;
      let bestAbsDx = tol + 1;
      let bestGuideX = null;

      let bestDy = 0;
      let bestAbsDy = tol + 1;
      let bestGuideY = null;

      for (const el of unselected) {
        const b = this._getBounds(el);
        const tX = [b.x, b.x + b.w / 2, b.x + b.w];
        const tY = [b.y, b.y + b.h / 2, b.y + b.h];

        for (const mx of mX) {
          for (const tx of tX) {
            const diff = tx - mx;
            if (Math.abs(diff) < bestAbsDx) {
              bestAbsDx = Math.abs(diff);
              bestDx = diff;
              bestGuideX = {
                axis: 'x',
                pos: tx,
                min: Math.min(movingBounds.y, b.y) - 24,
                max: Math.max(movingBounds.y + movingBounds.h, b.y + b.h) + 24
              };
            }
          }
        }

        for (const my of mY) {
          for (const ty of tY) {
            const diff = ty - my;
            if (Math.abs(diff) < bestAbsDy) {
              bestAbsDy = Math.abs(diff);
              bestDy = diff;
              bestGuideY = {
                axis: 'y',
                pos: ty,
                min: Math.min(movingBounds.x, b.x) - 24,
                max: Math.max(movingBounds.x + movingBounds.w, b.x + b.w) + 24
              };
            }
          }
        }
      }

      const guides = [];
      if (bestAbsDx <= tol && bestGuideX) guides.push(bestGuideX);
      else bestDx = 0;

      if (bestAbsDy <= tol && bestGuideY) guides.push(bestGuideY);
      else bestDy = 0;

      return { dx: bestDx, dy: bestDy, guides };
    }

    _onWheel(e) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.08 : 0.92;
        this.zoomBy(factor, e.clientX, e.clientY);
        return;
      }
      if (Math.abs(e.deltaX) > 0) {
        this.viewport.x -= e.deltaX;
        this.viewport.y -= e.deltaY;
        this.render();
        return;
      }
      if (e.shiftKey) {
        this.viewport.x -= e.deltaY;
        this.render();
        return;
      }
      const factor = e.deltaY < 0 ? 1.09 : 0.91;
      this.zoomBy(factor, e.clientX, e.clientY);
    }

    _getBoundsForList(list) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const el of list) {
        const b = this._getBounds(el);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
      }
      return { x: minX, y: minY, w: Math.max(12, maxX - minX), h: Math.max(12, maxY - minY) };
    }

    _getSelectionGroupBounds() {
      const selected = this._getSelectedElements();
      if (!selected.length) return null;
      return this._getBoundsForList(selected);
    }

    _getSelectedElements() {
      return this.elements.filter((el) => this.selectedIds.has(el.id));
    }

    _finishPolygonDraft() {
      if (!this.polygonDraft) return;
      const draft = this.polygonDraft;
      this.polygonDraft = null;
      if (draft.points.length >= 3) {
        this._pushUndo();
        this.elements.push(draft);
        this.selectedIds = new Set([draft.id]);
        this._notifySelection();
        this._emitChange();
      }
      this.render();
    }

    _onPointerDown(e) {
      if (!this.textInput.classList.contains('hidden')) {
        this._commitTextInput(true);
      }

      if (e.button === 1 || e.button === 2 || this.spacePressed || this.tool === 'pan') {
        this.interaction = {
          kind: 'pan',
          startX: e.clientX,
          startY: e.clientY,
          origX: this.viewport.x,
          origY: this.viewport.y
        };
        this.canvas.style.cursor = 'grabbing';
        return;
      }

      const pt = this._screenToWorld(e.clientX, e.clientY);

      if (this.tool === 'polygon') {
        if (!this.polygonDraft) {
          this.polygonDraft = {
            id: genId(),
            type: 'polygon',
            points: [{ x: pt.x, y: pt.y }],
            color: this.color,
            fill: hexToRgba(this.color, 0.1),
            strokeWidth: this.strokeWidth
          };
        } else {
          const first = this.polygonDraft.points[0];
          if (this.polygonDraft.points.length >= 3 && Math.hypot(pt.x - first.x, pt.y - first.y) <= 14 / this.viewport.zoom) {
            this._finishPolygonDraft();
            return;
          }
          this.polygonDraft.points.push({ x: pt.x, y: pt.y });
        }
        this.render();
        return;
      }

      if (this.tool === 'select') {
        const selected = this._getSelectedElements();
        if (selected.length === 1 && (selected[0].type === 'line' || selected[0].type === 'arrow')) {
          const handle = this._hitTestLineHandle(selected[0], pt.x, pt.y);
          if (handle) {
            this._pushUndo();
            this.interaction = { kind: 'resize-line', el: selected[0], handle };
            return;
          }
        } else if (selected.length >= 1) {
          const groupBounds = this._getSelectionGroupBounds();
          if (groupBounds) {
            if (selected.length === 1 && this._hitTestRotateHandle(groupBounds, pt.x, pt.y)) {
              this._pushUndo();
              this.interaction = {
                kind: 'rotate',
                el: selected[0],
                center: { x: groupBounds.x + groupBounds.w / 2, y: groupBounds.y + groupBounds.h / 2 }
              };
              return;
            }
            const handle = this._hitTestBoxHandle(groupBounds, pt.x, pt.y);
            if (handle) {
              this._pushUndo();
              this.interaction = {
                kind: 'resize-group',
                handle,
                origBounds: groupBounds,
                origItems: cloneElements(selected),
                targetRefs: selected
              };
              return;
            }
          }
        }

        const hit = this._hitTestElement(pt.x, pt.y);
        if (hit) {
          const idsToToggle = this._expandWithGroup(hit);
          if (e.shiftKey) {
            const allSelected = idsToToggle.every((id) => this.selectedIds.has(id));
            for (const id of idsToToggle) {
              if (allSelected) this.selectedIds.delete(id);
              else this.selectedIds.add(id);
            }
            this._notifySelection();
            this.render();
            return;
          }

          if (!this.selectedIds.has(hit.id)) {
            this.isolatedElementId = null;
            this.selectedIds = new Set(idsToToggle);
            this._notifySelection();
          }

          const group = this._getSelectedElements();
          this._pushUndo();
          this.interaction = {
            kind: 'move-group',
            startWorld: pt,
            origItems: cloneElements(group),
            origBounds: this._getBoundsForList(group),
            targetRefs: group,
            moved: false
          };
          this.render();
          return;
        }

        if (selected.length > 1) {
          const gb = this._getSelectionGroupBounds();
          if (gb && pt.x >= gb.x && pt.x <= gb.x + gb.w && pt.y >= gb.y && pt.y <= gb.y + gb.h) {
            this._pushUndo();
            this.interaction = {
              kind: 'move-group',
              startWorld: pt,
              origItems: cloneElements(selected),
              origBounds: gb,
              targetRefs: selected,
              moved: false
            };
            return;
          }
        }

        this.isolatedElementId = null;
        if (!e.shiftKey) {
          this.selectedIds.clear();
          this._notifySelection();
        }
        this.interaction = {
          kind: 'marquee',
          start: pt,
          additive: e.shiftKey,
          baseSelected: new Set(this.selectedIds)
        };
        this.marqueeRect = { x: pt.x, y: pt.y, w: 0, h: 0 };
        this.render();
        return;
      }

      if (this.tool === 'eraser') {
        this._pushUndo();
        this.interaction = { kind: 'erase', lastPt: pt, erasedAny: false };
        this.eraserCursor = pt;
        this._eraseAlongSegment(pt, pt);
        return;
      }

      if (this.tool === 'text') {
        this._openTextEditor(pt.x, pt.y, null);
        return;
      }

      if (this.tool === 'pen' || this.tool === 'highlighter') {
        this._pushUndo();
        const isHl = this.tool === 'highlighter';
        const el = {
          id: genId(),
          type: isHl ? 'highlighter' : 'pen',
          points: [{ x: pt.x, y: pt.y }],
          color: isHl && this.color === '#1e293b' ? '#eab308' : this.color,
          strokeWidth: isHl ? Math.max(18, this.strokeWidth * 4) : this.strokeWidth
        };
        this.elements.push(el);
        this.interaction = { kind: 'draw-stroke', el };
        this.render();
        return;
      }

      if (['rect', 'ellipse', 'diamond', 'line', 'arrow'].includes(this.tool)) {
        this._pushUndo();
        let el;
        if (this.tool === 'rect' || this.tool === 'ellipse' || this.tool === 'diamond') {
          el = {
            id: genId(),
            type: this.tool,
            x: pt.x,
            y: pt.y,
            w: 1,
            h: 1,
            color: this.color,
            fill: hexToRgba(this.color, 0.08),
            strokeWidth: this.strokeWidth
          };
        } else {
          const snap = this._findSnapTarget(pt.x, pt.y);
          el = {
            id: genId(),
            type: this.tool,
            x1: snap ? snap.x : pt.x,
            y1: snap ? snap.y : pt.y,
            x2: snap ? snap.x : pt.x,
            y2: snap ? snap.y : pt.y,
            color: this.color,
            strokeWidth: this.strokeWidth
          };
          if (snap) {
            el.startBinding = snap.binding;
            this.snapPreview = snap;
          }
        }
        this.elements.push(el);
        this.interaction = { kind: 'draw-shape', el, start: pt };
        this.render();
      }
    }

    _onPointerMove(e) {
      const pt = this._screenToWorld(e.clientX, e.clientY);

      if (this.tool === 'eraser' && !this.spacePressed) {
        this.eraserCursor = pt;
        if (!this.interaction) this.render();
      } else if ((this.tool === 'arrow' || this.tool === 'line') && !this.interaction) {
        const snap = this._findSnapTarget(pt.x, pt.y);
        if (Boolean(snap) !== Boolean(this.snapPreview) || (snap && this.snapPreview && snap.target.id !== this.snapPreview.target.id)) {
          this.snapPreview = snap;
          this.render();
        } else if (snap) {
          this.snapPreview = snap;
          this.render();
        }
      }

      if (!this.interaction) return;
      const inter = this.interaction;

      if (inter.kind === 'pan') {
        this.viewport.x = inter.origX + (e.clientX - inter.startX);
        this.viewport.y = inter.origY + (e.clientY - inter.startY);
        this.render();
        return;
      }

      if (inter.kind === 'rotate') {
        const ang = Math.atan2(pt.y - inter.center.y, pt.x - inter.center.x) * (180 / Math.PI) + 90;
        inter.el.rotation = e.shiftKey ? Math.round(ang / 15) * 15 : Math.round(ang);
        this.render();
        return;
      }

      if (inter.kind === 'marquee') {
        const x = Math.min(inter.start.x, pt.x);
        const y = Math.min(inter.start.y, pt.y);
        const w = Math.abs(pt.x - inter.start.x);
        const h = Math.abs(pt.y - inter.start.y);
        this.marqueeRect = { x, y, w, h };

        const next = new Set(inter.additive ? inter.baseSelected : []);
        for (const el of this.elements) {
          if (!this._isElementVisibleInStep(el)) continue;
          if (rectsIntersect(this.marqueeRect, this._getBounds(el))) {
            for (const id of this._expandWithGroup(el)) next.add(id);
          }
        }
        this.selectedIds = next;
        this._notifySelection();
        this.render();
        return;
      }

      if (inter.kind === 'draw-stroke') {
        const pts = inter.el.points;
        const last = pts[pts.length - 1];
        const minStep = 1.5 / this.viewport.zoom;
        if (Math.hypot(pt.x - last.x, pt.y - last.y) >= minStep) {
          pts.push({ x: pt.x, y: pt.y });
          this.render();
        }
      } else if (inter.kind === 'draw-shape') {
        const el = inter.el;
        if (el.type === 'rect' || el.type === 'ellipse' || el.type === 'diamond') {
          let dx = pt.x - inter.start.x;
          let dy = pt.y - inter.start.y;
          if (e.shiftKey) {
            const side = Math.max(Math.abs(dx), Math.abs(dy));
            dx = (dx < 0 ? -1 : 1) * side;
            dy = (dy < 0 ? -1 : 1) * side;
          }
          el.x = dx < 0 ? inter.start.x + dx : inter.start.x;
          el.y = dy < 0 ? inter.start.y + dy : inter.start.y;
          el.w = Math.abs(dx);
          el.h = Math.abs(dy);
        } else {
          let x2 = pt.x;
          let y2 = pt.y;
          const snap = !e.altKey ? this._findSnapTarget(pt.x, pt.y, el.id) : null;
          this.snapPreview = snap;
          if (snap) {
            el.endBinding = snap.binding;
            x2 = snap.x;
            y2 = snap.y;
          } else {
            delete el.endBinding;
            if (e.shiftKey) {
              const dx = x2 - el.x1;
              const dy = y2 - el.y1;
              const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
              const len = Math.hypot(dx, dy);
              x2 = el.x1 + Math.cos(angle) * len;
              y2 = el.y1 + Math.sin(angle) * len;
            }
          }
          el.x2 = x2;
          el.y2 = y2;
          this._updateConnectorEndpoints(el);
        }
        this.render();
      } else if (inter.kind === 'move-group') {
        let dx = pt.x - inter.startWorld.x;
        let dy = pt.y - inter.startWorld.y;

        if (!e.altKey) {
          const movedBounds = {
            x: inter.origBounds.x + dx,
            y: inter.origBounds.y + dy,
            w: inter.origBounds.w,
            h: inter.origBounds.h
          };
          const snap = this._computeSnapAndGuides(movedBounds, this.selectedIds);
          dx += snap.dx;
          dy += snap.dy;
          this.alignGuides = snap.guides;
        } else {
          this.alignGuides = [];
        }

        if (Math.hypot(dx, dy) > 0.5) inter.moved = true;
        const movedIds = new Set();
        const rigidArrows = new Set();
        for (let i = 0; i < inter.targetRefs.length; i++) {
          const ref = inter.targetRefs[i];
          this._applyMove(ref, inter.origItems[i], dx, dy);
          movedIds.add(ref.id);
          if (ref.type === 'line' || ref.type === 'arrow') {
            rigidArrows.add(ref.id);
            if (ref.startBinding && !this.selectedIds.has(ref.startBinding.elementId)) delete ref.startBinding;
            if (ref.endBinding && !this.selectedIds.has(ref.endBinding.elementId)) delete ref.endBinding;
          }
        }
        this._updateBoundConnectors(movedIds, rigidArrows);
        this.render();
      } else if (inter.kind === 'resize-line') {
        let tx = pt.x;
        let ty = pt.y;
        const snap = !e.altKey ? this._findSnapTarget(pt.x, pt.y, inter.el.id) : null;
        this.snapPreview = snap;

        if (snap) {
          if (inter.handle === 'p1') inter.el.startBinding = snap.binding;
          else inter.el.endBinding = snap.binding;
          tx = snap.x;
          ty = snap.y;
        } else {
          if (inter.handle === 'p1') delete inter.el.startBinding;
          else delete inter.el.endBinding;
          if (e.shiftKey) {
            const ax = inter.handle === 'p1' ? inter.el.x2 : inter.el.x1;
            const ay = inter.handle === 'p1' ? inter.el.y2 : inter.el.y1;
            const dx = tx - ax;
            const dy = ty - ay;
            const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
            const len = Math.hypot(dx, dy);
            tx = ax + Math.cos(angle) * len;
            ty = ay + Math.sin(angle) * len;
          }
        }

        if (inter.handle === 'p1') {
          inter.el.x1 = tx;
          inter.el.y1 = ty;
        } else {
          inter.el.x2 = tx;
          inter.el.y2 = ty;
        }
        this._updateConnectorEndpoints(inter.el);
        this.render();
      } else if (inter.kind === 'resize-group') {
        this._applyGroupResize(inter, pt, e.shiftKey);
        const movedIds = new Set(inter.targetRefs.map((r) => r.id));
        const rigidArrows = new Set(inter.targetRefs.filter((r) => r.type === 'line' || r.type === 'arrow').map((r) => r.id));
        this._updateBoundConnectors(movedIds, rigidArrows);
        this.render();
      } else if (inter.kind === 'erase') {
        this._eraseAlongSegment(inter.lastPt, pt);
        inter.lastPt = pt;
      }
    }

    _onPointerUp() {
      if (!this.interaction) return;
      const inter = this.interaction;
      this.interaction = null;
      this.marqueeRect = null;
      this.snapPreview = null;
      this.alignGuides = [];
      this._updateCursor();

      if (inter.kind === 'pan') {
        this._emitChange();
        return;
      }

      if (inter.kind === 'marquee') {
        this.render();
        return;
      }

      if (inter.kind === 'move-group' && !inter.moved) {
        this.undoStack.pop();
        this.render();
        return;
      }

      if (inter.kind === 'draw-shape') {
        const b = this._getBounds(inter.el);
        if (b.w < 5 && b.h < 5) {
          this.elements = this.elements.filter((el) => el.id !== inter.el.id);
          this.undoStack.pop();
          this.render();
          return;
        }
      }

      if (inter.kind === 'erase' && !inter.erasedAny) {
        this.undoStack.pop();
        return;
      }

      this.render();
      this._emitChange();
    }

    _onDoubleClick(e) {
      if (this.tool === 'polygon' && this.polygonDraft) {
        this._finishPolygonDraft();
        return;
      }
      const pt = this._screenToWorld(e.clientX, e.clientY);
      const hit = this._hitTestElement(pt.x, pt.y);
      if (hit && hit.type === 'text') {
        this._openTextEditor(hit.x, hit.y, hit);
      } else if (hit && hit.groupId) {
        this.isolatedElementId = hit.id;
        this.selectedIds = new Set([hit.id]);
        this._notifySelection();
        this.render();
      } else if (this.tool === 'select' && !hit) {
        this._openTextEditor(pt.x, pt.y, null);
      }
    }

    _openTextEditor(wx, wy, existingEl) {
      const screen = this._worldToScreen(wx, wy);
      this.editingTextId = existingEl ? existingEl.id : null;
      this.editingWorldPos = { x: wx, y: wy };
      this.textInput.value = existingEl ? existingEl.text : '';
      this.textInput.style.left = `${Math.max(12, screen.x)}px`;
      this.textInput.style.top = `${Math.max(58, screen.y)}px`;
      const fs = Math.round((existingEl ? existingEl.fontSize || 18 : 18) * this.viewport.zoom);
      this.textInput.style.fontSize = `${Math.max(12, Math.min(48, fs))}px`;
      this.textInput.style.color = existingEl
        ? (existingEl.color === '#1e293b' && document.documentElement.dataset.theme === 'dark' ? '#eceef2' : existingEl.color)
        : (this.color === '#1e293b' && document.documentElement.dataset.theme === 'dark' ? '#eceef2' : this.color);
      this.textInput.style.height = 'auto';
      this.textInput.classList.remove('hidden');
      setTimeout(() => {
        this.textInput.focus();
        this.textInput.style.height = `${this.textInput.scrollHeight + 2}px`;
      }, 0);
    }

    _commitTextInput(save) {
      if (this.textInput.classList.contains('hidden')) return;
      const val = this.textInput.value.trim();
      this.textInput.classList.add('hidden');
      const editId = this.editingTextId;
      this.editingTextId = null;

      if (!save) return;

      if (editId) {
        const el = this.elements.find((item) => item.id === editId);
        if (el) {
          this._pushUndo();
          if (!val) {
            this.elements = this.elements.filter((item) => item.id !== editId);
            this.selectedIds.delete(editId);
          } else {
            el.text = val;
            this._updateBoundConnectors(new Set([editId]), new Set());
          }
          this._notifySelection();
          this.render();
          this._emitChange();
        }
      } else if (val) {
        this._pushUndo();
        const el = {
          id: genId(),
          type: 'text',
          x: Math.round(this.editingWorldPos.x),
          y: Math.round(this.editingWorldPos.y),
          text: val,
          color: this.color,
          fontSize: 18
        };
        this.elements.push(el);
        this.selectedIds = new Set([el.id]);
        this._notifySelection();
        this.render();
        this._emitChange();
      }
    }

    _eraseAlongSegment(p1, p2) {
      const steps = Math.max(1, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / 8));
      let changed = false;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const wx = p1.x + (p2.x - p1.x) * t;
        const wy = p1.y + (p2.y - p1.y) * t;
        const hit = this._hitTestElement(wx, wy);
        if (hit) {
          this.elements = this.elements.filter((el) => el.id !== hit.id);
          this.selectedIds.delete(hit.id);
          for (const el of this.elements) {
            if (el.startBinding && el.startBinding.elementId === hit.id) delete el.startBinding;
            if (el.endBinding && el.endBinding.elementId === hit.id) delete el.endBinding;
          }
          if (this.interaction) this.interaction.erasedAny = true;
          changed = true;
        }
      }
      if (changed) {
        this._notifySelection();
        this._notifySteps();
        this._syncAnimationLoop();
      }
      this.render();
    }

    _applyMove(el, orig, dx, dy) {
      if (el.type === 'pen' || el.type === 'highlighter' || el.type === 'polygon') {
        el.points = orig.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      } else if (el.type === 'line' || el.type === 'arrow') {
        el.x1 = orig.x1 + dx;
        el.y1 = orig.y1 + dy;
        el.x2 = orig.x2 + dx;
        el.y2 = orig.y2 + dy;
        if (Array.isArray(orig.waypoints)) {
          el.waypoints = orig.waypoints.map((p) => ({ x: p.x + dx, y: p.y + dy }));
        }
      } else {
        el.x = orig.x + dx;
        el.y = orig.y + dy;
      }
    }

    _applyGroupResize(inter, pt, keepAspect) {
      const ob = inter.origBounds;
      let left = ob.x;
      let top = ob.y;
      let right = ob.x + ob.w;
      let bottom = ob.y + ob.h;
      const h = inter.handle;

      if (h.includes('w')) left = Math.min(right - 16, pt.x);
      if (h.includes('e')) right = Math.max(left + 16, pt.x);
      if (h.includes('n')) top = Math.min(bottom - 16, pt.y);
      if (h.includes('s')) bottom = Math.max(top + 16, pt.y);

      let newW = right - left;
      let newH = bottom - top;
      const hasImage = inter.origItems.some((item) => item.type === 'image' || item.type === 'latex');
      if ((keepAspect || (inter.origItems.length === 1 && hasImage)) && ob.w > 0 && ob.h > 0) {
        const aspect = ob.w / ob.h;
        if (newW / newH > aspect) newW = newH * aspect;
        else newH = newW / aspect;
        if (h.includes('w')) left = right - newW;
        if (h.includes('n')) top = bottom - newH;
      }

      const sx = newW / Math.max(1, ob.w);
      const sy = newH / Math.max(1, ob.h);

      for (let i = 0; i < inter.targetRefs.length; i++) {
        const el = inter.targetRefs[i];
        const orig = inter.origItems[i];
        if (el.type === 'pen' || el.type === 'highlighter' || el.type === 'polygon') {
          el.points = orig.points.map((p) => ({
            x: left + (p.x - ob.x) * sx,
            y: top + (p.y - ob.y) * sy
          }));
        } else if (el.type === 'line' || el.type === 'arrow') {
          el.x1 = left + (orig.x1 - ob.x) * sx;
          el.y1 = top + (orig.y1 - ob.y) * sy;
          el.x2 = left + (orig.x2 - ob.x) * sx;
          el.y2 = top + (orig.y2 - ob.y) * sy;
        } else if (el.type === 'text') {
          el.x = left + (orig.x - ob.x) * sx;
          el.y = top + (orig.y - ob.y) * sy;
          el.fontSize = Math.max(11, Math.min(72, Math.round((orig.fontSize || 18) * ((sx + sy) / 2))));
        } else {
          el.x = left + (orig.x - ob.x) * sx;
          el.y = top + (orig.y - ob.y) * sy;
          el.w = Math.max(10, orig.w * sx);
          el.h = Math.max(10, orig.h * sy);
        }
      }
    }

    _getBounds(el) {
      if (el.type === 'pen' || el.type === 'highlighter' || el.type === 'polygon') {
        const pts = el.points || [];
        if (!pts.length) return { x: 0, y: 0, w: 10, h: 10 };
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of pts) {
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
        return { x: minX, y: minY, w: Math.max(10, maxX - minX), h: Math.max(10, maxY - minY) };
      }
      if (el.type === 'line' || el.type === 'arrow') {
        const pts = [{ x: el.x1, y: el.y1 }, ...(el.waypoints || []), { x: el.x2, y: el.y2 }];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of pts) {
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
        return { x: minX, y: minY, w: Math.max(8, maxX - minX), h: Math.max(8, maxY - minY) };
      }
      if (el.type === 'text') {
        const lines = (el.text || '').split('\n');
        const fs = el.fontSize || 16;
        this.ctx.save();
        this.ctx.font = `500 ${fs}px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif`;
        const maxW = Math.max(...lines.map((l) => this.ctx.measureText(l).width), 24);
        this.ctx.restore();
        return { x: el.x, y: el.y, w: Math.ceil(maxW + 6), h: Math.ceil(lines.length * fs * 1.35) };
      }
      return { x: el.x || 0, y: el.y || 0, w: el.w || 120, h: el.h || 80 };
    }

    _hitTestElement(wx, wy) {
      const tol = 10 / this.viewport.zoom;
      for (let i = this.elements.length - 1; i >= 0; i--) {
        const el = this.elements[i];
        if (!this._isElementVisibleInStep(el)) continue;
        if (el.type === 'pen' || el.type === 'highlighter') {
          const b = this._getBounds(el);
          const pad = tol + (el.strokeWidth || 4) / 2;
          if (wx < b.x - pad || wx > b.x + b.w + pad || wy < b.y - pad || wy > b.y + b.h + pad) continue;
          const pts = el.points;
          for (let j = 0; j < pts.length - 1; j++) {
            if (distToSegment(wx, wy, pts[j].x, pts[j].y, pts[j + 1].x, pts[j + 1].y) <= pad) return el;
          }
          if (pts.length === 1 && Math.hypot(wx - pts[0].x, wy - pts[0].y) <= pad) return el;
        } else if (el.type === 'line' || el.type === 'arrow') {
          const pts = [{ x: el.x1, y: el.y1 }, ...(el.waypoints || []), { x: el.x2, y: el.y2 }];
          for (let j = 0; j < pts.length - 1; j++) {
            if (distToSegment(wx, wy, pts[j].x, pts[j].y, pts[j + 1].x, pts[j + 1].y) <= tol) return el;
          }
        } else if (el.type === 'container') {
          const b = this._getBounds(el);
          const onBorder =
            (Math.abs(wx - b.x) <= tol || Math.abs(wx - (b.x + b.w)) <= tol ||
             Math.abs(wy - b.y) <= tol || Math.abs(wy - (b.y + b.h)) <= tol ||
             wy <= b.y + 30) &&
            wx >= b.x - tol && wx <= b.x + b.w + tol && wy >= b.y - tol && wy <= b.y + b.h + tol;
          if (onBorder) return el;
        } else {
          const b = this._getBounds(el);
          if (wx >= b.x - tol && wx <= b.x + b.w + tol && wy >= b.y - tol && wy <= b.y + b.h + tol) return el;
        }
      }
      return null;
    }

    _hitTestLineHandle(el, wx, wy) {
      const tol = 10 / this.viewport.zoom;
      if (Math.hypot(wx - el.x1, wy - el.y1) <= tol) return 'p1';
      if (Math.hypot(wx - el.x2, wy - el.y2) <= tol) return 'p2';
      return null;
    }

    _hitTestRotateHandle(b, wx, wy) {
      const pad = 5 / this.viewport.zoom;
      const rx = b.x + b.w / 2;
      const ry = b.y - pad - 22 / this.viewport.zoom;
      return Math.hypot(wx - rx, wy - ry) <= 10 / this.viewport.zoom;
    }

    _hitTestBoxHandle(b, wx, wy) {
      const pad = 5 / this.viewport.zoom;
      const tol = 10 / this.viewport.zoom;
      const handles = [
        { name: 'nw', x: b.x - pad, y: b.y - pad },
        { name: 'ne', x: b.x + b.w + pad, y: b.y - pad },
        { name: 'sw', x: b.x - pad, y: b.y + b.h + pad },
        { name: 'se', x: b.x + b.w + pad, y: b.y + b.h + pad }
      ];
      for (const h of handles) {
        if (Math.hypot(wx - h.x, wy - h.y) <= tol) return h.name;
      }
      return null;
    }

    render() {
      const ctx = this.ctx;
      const dpr = window.devicePixelRatio || 1;
      const w = this.canvas.width / dpr;
      const h = this.canvas.height / dpr;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      this._drawDotGrid(ctx, w, h);

      ctx.translate(this.viewport.x, this.viewport.y);
      ctx.scale(this.viewport.zoom, this.viewport.zoom);

      for (const el of this.elements) {
        if (this._isElementVisibleInStep(el)) {
          this._drawElement(ctx, el);
        }
      }

      if (this.polygonDraft && this.polygonDraft.points.length) {
        ctx.save();
        ctx.strokeStyle = this.polygonDraft.color;
        ctx.fillStyle = this.polygonDraft.fill;
        ctx.lineWidth = this.polygonDraft.strokeWidth;
        ctx.beginPath();
        const pts = this.polygonDraft.points;
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
        for (const p of pts) {
          ctx.fillStyle = '#2563eb';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4 / this.viewport.zoom, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      this._drawSnapPreview(ctx);
      this._drawAlignGuides(ctx);
      this._drawSelectionOverlay(ctx);

      if (this.marqueeRect) {
        ctx.save();
        ctx.fillStyle = 'rgba(37, 99, 235, 0.1)';
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.25 / this.viewport.zoom;
        ctx.fillRect(this.marqueeRect.x, this.marqueeRect.y, this.marqueeRect.w, this.marqueeRect.h);
        ctx.strokeRect(this.marqueeRect.x, this.marqueeRect.y, this.marqueeRect.w, this.marqueeRect.h);
        ctx.restore();
      }

      if (this.eraserCursor && this.tool === 'eraser' && !this.spacePressed) {
        ctx.save();
        const r = 10 / this.viewport.zoom;
        ctx.strokeStyle = '#e11d48';
        ctx.lineWidth = 1.5 / this.viewport.zoom;
        ctx.fillStyle = 'rgba(225, 29, 72, 0.1)';
        ctx.beginPath();
        ctx.arc(this.eraserCursor.x, this.eraserCursor.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    }

    _drawSnapPreview(ctx) {
      if (!this.snapPreview) return;
      const { target, binding, ports } = this.snapPreview;
      const b = this._getBounds(target);
      const pad = 4 / this.viewport.zoom;

      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.fillStyle = 'rgba(37, 99, 235, 0.06)';
      ctx.lineWidth = 1.5 / this.viewport.zoom;
      ctx.fillRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
      ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);

      for (const p of ports) {
        const isActive = binding.side === p.side;
        const r = (isActive ? 6 : 4) / this.viewport.zoom;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isActive ? '#2563eb' : '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.5 / this.viewport.zoom;
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawAlignGuides(ctx) {
      if (!this.alignGuides.length) return;
      ctx.save();
      ctx.strokeStyle = '#ec4899';
      ctx.lineWidth = 1 / this.viewport.zoom;
      ctx.setLineDash([4 / this.viewport.zoom, 3 / this.viewport.zoom]);
      for (const g of this.alignGuides) {
        ctx.beginPath();
        if (g.axis === 'x') {
          ctx.moveTo(g.pos, g.min);
          ctx.lineTo(g.pos, g.max);
        } else {
          ctx.moveTo(g.min, g.pos);
          ctx.lineTo(g.max, g.pos);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    _drawDotGrid(ctx, w, h) {
      const zoom = this.viewport.zoom;
      let step = GRID_STEP;
      while (step * zoom < 14) step *= 2;
      const dotColor = document.documentElement.dataset.theme === 'dark' ? '#2e333d' : '#d6d3cb';
      const worldLeft = -this.viewport.x / zoom;
      const worldTop = -this.viewport.y / zoom;
      const worldRight = (w - this.viewport.x) / zoom;
      const worldBottom = (h - this.viewport.y) / zoom;

      const startX = Math.floor(worldLeft / step) * step;
      const startY = Math.floor(worldTop / step) * step;
      const radius = Math.max(0.8, Math.min(1.5, 1.15 * Math.sqrt(zoom)));

      ctx.save();
      ctx.fillStyle = dotColor;
      for (let wx = startX; wx <= worldRight; wx += step) {
        const sx = wx * zoom + this.viewport.x;
        for (let wy = startY; wy <= worldBottom; wy += step) {
          const sy = wy * zoom + this.viewport.y;
          ctx.fillRect(sx - radius * 0.5, sy - radius * 0.5, radius * 1.4, radius * 1.4);
        }
      }
      ctx.restore();
    }

    _drawElement(ctx, el) {
      ctx.save();
      const isDark = document.documentElement.dataset.theme === 'dark';
      const resolvedColor = (el.color === '#1e293b' || el.color === '#0f172a') && isDark ? '#eceef2' : (el.color || '#1e293b');
      if (Number.isFinite(el.opacity)) ctx.globalAlpha = el.opacity;
      if (el.rotation) {
        const b = this._getBounds(el);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        ctx.translate(cx, cy);
        ctx.rotate((el.rotation * Math.PI) / 180);
        ctx.translate(-cx, -cy);
      }
      if (el.dashed) ctx.setLineDash([7, 5]);

      if (el.type === 'pen' || el.type === 'highlighter') {
        const pts = el.points;
        if (!pts || !pts.length) {
          ctx.restore();
          return;
        }
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (el.type === 'highlighter') {
          ctx.globalAlpha = isDark ? 0.38 : 0.42;
          if (!isDark) ctx.globalCompositeOperation = 'multiply';
        }
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 1) {
          ctx.lineTo(pts[0].x + 0.1, pts[0].y + 0.1);
        } else {
          for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i].x + pts[i + 1].x) / 2;
            const my = (pts[i].y + pts[i + 1].y) / 2;
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
          }
          const last = pts[pts.length - 1];
          ctx.lineTo(last.x, last.y);
        }
        ctx.stroke();
      } else if (el.type === 'rect' || el.type === 'container') {
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth !== undefined ? el.strokeWidth : 2;
        const r = el.type === 'container' ? 10 : Math.min(8, Math.abs(el.w) * 0.2, Math.abs(el.h) * 0.2);
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(el.x, el.y, el.w, el.h, r);
        else ctx.rect(el.x, el.y, el.w, el.h);
        if (el.fill && el.fill !== 'none') {
          ctx.fillStyle = el.fill === '#ffffff' && isDark ? '#1b1e23' : el.fill;
          ctx.fill();
        }
        if (ctx.lineWidth > 0 && resolvedColor !== 'transparent') ctx.stroke();
        if (el.type === 'container' && el.title) {
          ctx.setLineDash([]);
          ctx.fillStyle = resolvedColor;
          ctx.font = '700 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif';
          ctx.textBaseline = 'top';
          ctx.fillText(el.title, el.x + 12, el.y + 10);
        }
      } else if (el.type === 'ellipse') {
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        ctx.beginPath();
        ctx.ellipse(el.x + el.w / 2, el.y + el.h / 2, Math.abs(el.w / 2), Math.abs(el.h / 2), 0, 0, Math.PI * 2);
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
        ctx.stroke();
      } else if (el.type === 'diamond') {
        const mx = el.x + el.w / 2;
        const my = el.y + el.h / 2;
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(mx, el.y);
        ctx.lineTo(el.x + el.w, my);
        ctx.lineTo(mx, el.y + el.h);
        ctx.lineTo(el.x, my);
        ctx.closePath();
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
        ctx.stroke();
      } else if (el.type === 'cylinder') {
        const ry = Math.min(14, el.h * 0.18);
        const rx = Math.abs(el.w / 2);
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        ctx.beginPath();
        ctx.moveTo(el.x, el.y + ry);
        ctx.lineTo(el.x, el.y + el.h - ry);
        ctx.ellipse(el.x + rx, el.y + el.h - ry, rx, ry, 0, Math.PI, 0, true);
        ctx.lineTo(el.x + el.w, el.y + ry);
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(el.x + rx, el.y + ry, rx, ry, 0, 0, Math.PI * 2);
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
        ctx.stroke();
      } else if (el.type === 'cloud') {
        const x = el.x, y = el.y, w = el.w, h = el.h;
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        ctx.beginPath();
        ctx.moveTo(x + w * 0.25, y + h * 0.78);
        ctx.bezierCurveTo(x + w * 0.05, y + h * 0.78, x + w * 0.03, y + h * 0.45, x + w * 0.2, y + h * 0.4);
        ctx.bezierCurveTo(x + w * 0.2, y + h * 0.16, x + w * 0.46, y + h * 0.1, x + w * 0.58, y + h * 0.24);
        ctx.bezierCurveTo(x + w * 0.72, y + h * 0.1, x + w * 0.92, y + h * 0.24, x + w * 0.88, y + h * 0.44);
        ctx.bezierCurveTo(x + w * 0.99, y + h * 0.52, x + w * 0.94, y + h * 0.78, x + w * 0.76, y + h * 0.78);
        ctx.closePath();
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
        ctx.stroke();
      } else if (el.type === 'actor') {
        const acx = el.x + el.w / 2;
        const hy = el.y + 16;
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(acx, hy, 11, 0, Math.PI * 2);
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(acx, hy + 11); ctx.lineTo(acx, hy + 34);
        ctx.moveTo(acx - 16, hy + 20); ctx.lineTo(acx + 16, hy + 20);
        ctx.moveTo(acx, hy + 34); ctx.lineTo(acx - 13, hy + 52);
        ctx.moveTo(acx, hy + 34); ctx.lineTo(acx + 13, hy + 52);
        ctx.stroke();
      } else if (el.type === 'table') {
        this._drawTable(ctx, el, resolvedColor, isDark);
      } else if (el.type === 'polygon') {
        const pts = el.points || [];
        if (pts.length) {
          ctx.strokeStyle = resolvedColor;
          ctx.lineWidth = el.strokeWidth || 2;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.closePath();
          if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
          ctx.stroke();
        }
      } else if (el.type === 'path' && el.d && window.Path2D) {
        ctx.save();
        ctx.translate(el.x || 0, el.y || 0);
        const p2d = new Path2D(el.d);
        ctx.strokeStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(p2d); }
        ctx.stroke(p2d);
        ctx.restore();
      } else if (el.type === 'line' || el.type === 'arrow') {
        const pts = [{ x: el.x1, y: el.y1 }, ...(el.waypoints || []), { x: el.x2, y: el.y2 }];
        ctx.strokeStyle = resolvedColor;
        ctx.fillStyle = resolvedColor;
        ctx.lineWidth = el.strokeWidth || 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();

        ctx.setLineDash([]);
        if (el.type === 'arrow') {
          const headLen = 11 + (el.strokeWidth || 2);
          const prev = pts[pts.length - 2];
          const end = pts[pts.length - 1];
          const ang = Math.atan2(end.y - prev.y, end.x - prev.x);
          ctx.beginPath();
          ctx.moveTo(end.x, end.y);
          ctx.lineTo(end.x - headLen * Math.cos(ang - Math.PI / 7), end.y - headLen * Math.sin(ang - Math.PI / 7));
          ctx.lineTo(end.x - headLen * Math.cos(ang + Math.PI / 7), end.y - headLen * Math.sin(ang + Math.PI / 7));
          ctx.closePath();
          ctx.fill();

          if (el.bidirectional) {
            const p0 = pts[0], p1 = pts[1];
            const ang0 = Math.atan2(p0.y - p1.y, p0.x - p1.x);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p0.x - headLen * Math.cos(ang0 - Math.PI / 7), p0.y - headLen * Math.sin(ang0 - Math.PI / 7));
            ctx.lineTo(p0.x - headLen * Math.cos(ang0 + Math.PI / 7), p0.y - headLen * Math.sin(ang0 + Math.PI / 7));
            ctx.closePath();
            ctx.fill();
          }
        }

        if (el.animate || (this.activeStep !== null && el.step === this.activeStep)) {
          const t = ((this._animTime || 0) / 1400) % 1;
          const pkt = pointAlongPolyline(pts, t);
          ctx.beginPath();
          ctx.arc(pkt.x, pkt.y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = '#2563eb';
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }
      } else if (el.type === 'text') {
        const fs = el.fontSize || 16;
        ctx.fillStyle = resolvedColor;
        ctx.font = `500 ${fs}px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif`;
        ctx.textBaseline = 'top';
        const lines = (el.text || '').split('\n');
        lines.forEach((line, idx) => {
          ctx.fillText(line, el.x, el.y + idx * fs * 1.35);
        });
      } else if (el.type === 'code') {
        this._drawCodeBlock(ctx, el);
      } else if (el.type === 'latex') {
        const img = this._ensureLatexImage(el);
        if (img && img.complete && img.naturalWidth > 0) {
          ctx.drawImage(img, el.x, el.y, el.w || img.naturalWidth, el.h || img.naturalHeight);
        } else {
          ctx.fillStyle = resolvedColor;
          ctx.font = '14px ui-monospace, monospace';
          ctx.fillText(el.tex || '', el.x, el.y + 18);
        }
      } else if (el.type === 'chart') {
        this._drawChart(ctx, el, isDark);
      } else if (el.type === 'image' && el.src) {
        const img = this._ensureImage(el.src);
        if (img && img.complete && img.naturalWidth > 0) {
          ctx.drawImage(img, el.x, el.y, el.w, el.h);
        } else {
          ctx.strokeStyle = '#94a3b8';
          ctx.strokeRect(el.x, el.y, el.w, el.h);
        }
        if (el.caption) {
          ctx.fillStyle = isDark ? '#cbd5e1' : '#475569';
          ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif';
          ctx.textBaseline = 'top';
          ctx.fillText(el.caption, el.x, el.y + el.h + 6);
        }
      }

      const showBadge =
        Number.isFinite(el.step) &&
        !el._stepHideBadge &&
        el.type !== 'arrow' &&
        el.type !== 'line' &&
        !(el.type === 'text' && el.groupId) &&
        el.strokeWidth !== 0;

      if (showBadge) {
        const b = this._getBounds(el);
        const bx = b.x - 4;
        const by = b.y - 4;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(bx, by, 9, 0, Math.PI * 2);
        ctx.fillStyle = '#7c3aed';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 10.5px -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(el.step), bx, by + 0.5);
      }

      ctx.restore();
    }

    _drawTable(ctx, el, color, isDark) {
      const headers = Array.isArray(el.headers) ? el.headers : [];
      const rows = Array.isArray(el.rows) ? el.rows : [];
      const colCount = Math.max(headers.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)), 1);
      const colWidths = Array.isArray(el.colWidths) && el.colWidths.length === colCount
        ? el.colWidths
        : new Array(colCount).fill(el.w / colCount);
      const bg = isDark ? '#1e222a' : '#ffffff';
      const fg = isDark ? '#e2e8f0' : '#1e293b';

      ctx.fillStyle = bg;
      ctx.strokeStyle = color;
      ctx.lineWidth = el.strokeWidth || 1.8;
      ctx.fillRect(el.x, el.y, el.w, el.h);
      ctx.strokeRect(el.x, el.y, el.w, el.h);

      let curY = el.y;
      ctx.textBaseline = 'middle';
      if (el.title) {
        ctx.fillStyle = el.fill || 'rgba(37, 99, 235, 0.1)';
        ctx.fillRect(el.x, curY, el.w, 30);
        ctx.strokeRect(el.x, curY, el.w, 30);
        ctx.fillStyle = color;
        ctx.font = '700 13px -apple-system, sans-serif';
        ctx.fillText(el.title, el.x + 10, curY + 15);
        curY += 30;
      }
      if (headers.length) {
        let curX = el.x;
        for (let c = 0; c < colCount; c++) {
          const cw = colWidths[c];
          ctx.fillStyle = el.fill || 'rgba(37, 99, 235, 0.08)';
          ctx.fillRect(curX, curY, cw, 28);
          ctx.strokeRect(curX, curY, cw, 28);
          ctx.fillStyle = fg;
          ctx.font = '600 12px -apple-system, sans-serif';
          ctx.fillText(String(headers[c] ?? ''), curX + 8, curY + 14);
          curX += cw;
        }
        curY += 28;
      }
      for (const row of rows) {
        let curX = el.x;
        for (let c = 0; c < colCount; c++) {
          const cw = colWidths[c];
          ctx.strokeRect(curX, curY, cw, 28);
          ctx.fillStyle = fg;
          ctx.font = '400 12px -apple-system, sans-serif';
          ctx.fillText(String((row && row[c]) ?? ''), curX + 8, curY + 14);
          curX += cw;
        }
        curY += 28;
      }
    }

    _drawCodeBlock(ctx, el) {
      const w = el.w || 340;
      const h = el.h || 140;
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(el.x, el.y, w, h, 8);
      else ctx.rect(el.x, el.y, w, h);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 11px ui-monospace, Consolas, monospace';
      ctx.textBaseline = 'top';
      ctx.fillText(el.language || 'code', el.x + 12, el.y + 10);

      ctx.fillStyle = '#e2e8f0';
      ctx.font = '12.5px ui-monospace, Consolas, monospace';
      const lines = String(el.code || '').split('\n');
      lines.forEach((line, idx) => {
        ctx.fillText(line, el.x + 12, el.y + 30 + idx * 17);
      });
    }

    _drawChart(ctx, el, isDark) {
      const x = el.x || 0, y = el.y || 0, w = el.w || 420, h = el.h || 260;
      const padL = 48, padR = 20, padT = el.title ? 34 : 18, padB = 34;
      const pw = Math.max(40, w - padL - padR);
      const ph = Math.max(40, h - padT - padB);
      const bg = isDark ? '#1e222a' : '#ffffff';
      const border = isDark ? '#334155' : '#cbd5e1';
      const fg = isDark ? '#e2e8f0' : '#1e293b';
      const gridCol = isDark ? '#2d333d' : '#e2e8f0';

      ctx.fillStyle = bg;
      ctx.strokeStyle = border;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, 8);
      else ctx.rect(x, y, w, h);
      ctx.fill();
      ctx.stroke();

      if (el.title) {
        ctx.fillStyle = fg;
        ctx.font = '600 14px -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(el.title, x + w / 2, y + 10);
      }

      const series = Array.isArray(el.series) ? el.series : [];
      let minX = Number.isFinite(el.minX) ? el.minX : Infinity;
      let maxX = Number.isFinite(el.maxX) ? el.maxX : -Infinity;
      let minY = Number.isFinite(el.minY) ? el.minY : Infinity;
      let maxY = Number.isFinite(el.maxY) ? el.maxY : -Infinity;
      for (const s of series) {
        for (const p of s.points || []) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      }
      if (!Number.isFinite(minX) || minX === maxX) { minX = 0; maxX = 10; }
      if (!Number.isFinite(minY) || minY === maxY) { minY = 0; maxY = 10; }
      const spanX = maxX - minX || 1;
      const spanY = maxY - minY || 1;
      const mapX = (vx) => x + padL + ((vx - minX) / spanX) * pw;
      const mapY = (vy) => y + padT + ph - ((vy - minY) / spanY) * ph;

      ctx.strokeStyle = gridCol;
      ctx.lineWidth = 1;
      ctx.fillStyle = '#64748b';
      ctx.font = '10px -apple-system, sans-serif';
      for (let i = 0; i <= 4; i++) {
        const gx = x + padL + (pw * i) / 4;
        const gy = y + padT + (ph * i) / 4;
        ctx.beginPath();
        ctx.moveTo(gx, y + padT); ctx.lineTo(gx, y + padT + ph);
        ctx.moveTo(x + padL, gy); ctx.lineTo(x + padL + pw, gy);
        ctx.stroke();

        ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText((minX + (spanX * i) / 4).toFixed(1), gx, y + padT + ph + 5);
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText((maxY - (spanY * i) / 4).toFixed(1), x + padL - 6, gy);
      }

      ctx.strokeStyle = fg;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x + padL, y + padT); ctx.lineTo(x + padL, y + padT + ph); ctx.lineTo(x + padL + pw, y + padT + ph);
      ctx.stroke();

      const palette = ['#2563eb', '#059669', '#e11d48', '#7c3aed', '#eab308'];
      series.forEach((s, idx) => {
        const col = s.color || palette[idx % palette.length];
        const pts = s.points || [];
        if (el.chartType === 'bar') {
          const bw = Math.max(8, (pw / Math.max(1, pts.length)) * 0.6);
          ctx.fillStyle = col;
          pts.forEach((p, bi) => {
            const bx = x + padL + ((bi + 0.5) / Math.max(1, pts.length)) * pw - bw / 2;
            const by = mapY(p.y);
            ctx.fillRect(bx, by, bw, Math.max(2, y + padT + ph - by));
          });
        } else if (el.chartType === 'scatter') {
          ctx.fillStyle = col;
          for (const p of pts) {
            ctx.beginPath();
            ctx.arc(mapX(p.x), mapY(p.y), 4, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (pts.length > 1) {
          ctx.strokeStyle = col;
          ctx.lineWidth = 2.4;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(mapX(pts[0].x), mapY(pts[0].y));
          for (let pi = 1; pi < pts.length; pi++) ctx.lineTo(mapX(pts[pi].x), mapY(pts[pi].y));
          ctx.stroke();
        }
      });
    }

    _drawSelectionOverlay(ctx) {
      const selected = this._getSelectedElements();
      if (!selected.length) return;

      ctx.save();
      const pad = 5 / this.viewport.zoom;
      const hs = HANDLE_SIZE / this.viewport.zoom;
      const isGrouped = selected.some((el) => Boolean(el.groupId));

      if (selected.length > 1) {
        ctx.strokeStyle = isGrouped ? 'rgba(124, 58, 237, 0.35)' : 'rgba(37, 99, 235, 0.4)';
        ctx.lineWidth = 1 / this.viewport.zoom;
        for (const el of selected) {
          const b = this._getBounds(el);
          ctx.strokeRect(b.x - pad * 0.5, b.y - pad * 0.5, b.w + pad, b.h + pad);
        }
      }

      if (selected.length === 1 && (selected[0].type === 'line' || selected[0].type === 'arrow')) {
        const el = selected[0];
        ctx.lineWidth = 1.5 / this.viewport.zoom;
        for (const [p, bound] of [
          [{ x: el.x1, y: el.y1 }, Boolean(el.startBinding)],
          [{ x: el.x2, y: el.y2 }, Boolean(el.endBinding)]
        ]) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, hs * 0.65, 0, Math.PI * 2);
          ctx.fillStyle = bound ? '#2563eb' : '#ffffff';
          ctx.fill();
          ctx.strokeStyle = '#2563eb';
          ctx.stroke();
        }
        ctx.restore();
        return;
      }

      const gb = this._getSelectionGroupBounds();
      if (!gb) {
        ctx.restore();
        return;
      }

      const strokeCol = isGrouped ? '#7c3aed' : '#2563eb';
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 1.5 / this.viewport.zoom;
      ctx.setLineDash([5 / this.viewport.zoom, 4 / this.viewport.zoom]);
      ctx.strokeRect(gb.x - pad, gb.y - pad, gb.w + pad * 2, gb.h + pad * 2);
      ctx.setLineDash([]);

      const pts = [
        { x: gb.x - pad, y: gb.y - pad },
        { x: gb.x + gb.w + pad, y: gb.y - pad },
        { x: gb.x - pad, y: gb.y + gb.h + pad },
        { x: gb.x + gb.w + pad, y: gb.y + gb.h + pad }
      ];
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = strokeCol;
      for (const p of pts) {
        ctx.fillRect(p.x - hs / 2, p.y - hs / 2, hs, hs);
        ctx.strokeRect(p.x - hs / 2, p.y - hs / 2, hs, hs);
      }

      if (selected.length === 1) {
        const rx = gb.x + gb.w / 2;
        const ry = gb.y - pad - 22 / this.viewport.zoom;
        ctx.beginPath();
        ctx.moveTo(rx, gb.y - pad);
        ctx.lineTo(rx, ry);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(rx, ry, hs * 0.58, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      ctx.restore();
    }

    renderToDataUrl() {
      if (!this.elements.length) return null;
      const b = this._getBoundsForList(this.elements);
      const pad = 28;
      const width = Math.max(200, Math.ceil(b.w + pad * 2));
      const height = Math.max(140, Math.ceil(b.h + pad * 2));
      const off = document.createElement('canvas');
      off.width = width * 2;
      off.height = height * 2;
      const octx = off.getContext('2d');
      octx.scale(2, 2);
      octx.fillStyle = document.documentElement.dataset.theme === 'dark' ? '#181a1f' : '#fcfbf8';
      octx.fillRect(0, 0, width, height);
      octx.translate(-b.x + pad, -b.y + pad);
      for (const el of this.elements) {
        if (this._isElementVisibleInStep(el)) {
          this._drawElement(octx, el);
        }
      }
      return off.toDataURL('image/png');
    }

    _emitChange() {
      if (this.callbacks.onChange) {
        this.callbacks.onChange(this.getScene());
      }
    }
  }

  window.WhiteboardEngine = WhiteboardEngine;
})();
