const parseViewport = (str) =>
  str
    ?.split(/[,;\s]/) // NOTE: technically, only the comma is valid
    ?.filter((x) => x)
    ?.map((x) => x.split("=").map((x) => x.trim()));

const getViewport = (doc, viewport) => {
  // use `viewBox` for SVG
  if (doc.documentElement.localName === "svg") {
    const [, , width, height] = doc.documentElement.getAttribute("viewBox")?.split(/\s/) ?? [];
    return { width, height };
  }

  // get `viewport` `meta` element
  const meta = parseViewport(doc.querySelector('meta[name="viewport"]')?.getAttribute("content"));
  if (meta) return Object.fromEntries(meta);

  // fallback to book's viewport
  if (typeof viewport === "string") return parseViewport(viewport);
  if (viewport?.width && viewport.height) return viewport;

  // if no viewport (possibly with image directly in spine), get image size
  const img = doc.querySelector("img");
  if (img) return { width: img.naturalWidth, height: img.naturalHeight };

  // just show *something*, i guess...
  console.warn(new Error("Missing viewport properties"));
  return { width: 1000, height: 2000 };
};

export class FixedLayout extends HTMLElement {
  static observedAttributes = ["zoom", "zoom-factor", "spread", "flow"];
  #root = this.attachShadow({ mode: "closed" });
  #observer = new ResizeObserver(() => this.#render());
  #spreads;
  #index = -1;
  defaultViewport;
  spread;
  #portrait = false;
  #left;
  #right;
  #center;
  #side;
  #zoom;
  #zoomFactor = 1;
  #fitFactors = [1];
  #flow = "paginated";
  #scrolledIndex = 0;
  #scrolledContainer = null;
  #scrolledSlots = [];
  #scrolledSyncRaf = 0;
  #scrolledEpoch = 0;
  #scrolledNavSeq = 0;
  #scrolledLastReportIndex = -1;
  #scrolledHandler = null;
  get scrolled() {
    return this.#flow === "scrolled";
  }
  getFitZoomFactors() { return this.#fitFactors; }
  constructor() {
    super();

    const sheet = new CSSStyleSheet();
    this.#root.adoptedStyleSheets = [sheet];
    sheet.replaceSync(`:host {
            width: 100%;
            height: 100%;
            display: flex;
            justify-content: safe center;
            align-items: safe center;
            overflow: auto;
        }
        :host([flow="scrolled"]) {
            display: block;
        }
        .fxl-scroll-list {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 16px;
            padding: 16px;
            min-width: 100%;
            width: max-content;
            box-sizing: border-box;
        }
        .fxl-scroll-slot {
            position: relative;
            flex-shrink: 0;
            overflow: hidden;
            box-shadow: 0 2px 12px rgba(0, 0, 0, 0.2);
            border-radius: 2px;
            background: rgba(128, 128, 128, 0.08);
        }`);

    this.#observer.observe(this);
  }
  attributeChangedCallback(name, previous, value) {
    if (value === previous) return;
    switch (name) {
      case "zoom":
        this.#zoom =
          value !== "fit-width" && value !== "fit-page" ? Number.parseFloat(value) : value;
        this.#render();
        break;
      case "zoom-factor": {
        const parsed = Number.parseFloat(value);
        this.#zoomFactor = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
        this.#render();
        break;
      }
      case "spread":
        // open() already builds the configured spread before the initial navigation.
        if (this.spread === value) break;
        this.spread = value;
        if (this.#flow !== "scrolled") void this.#applySpreadChange(value);
        else if (this.book?.rendition) this.book.rendition.spread = value;
        break;
      case "flow": {
        const nextFlow = value === "scrolled" ? "scrolled" : "paginated";
        if (this.#flow === nextFlow) break;
        const currentSectionIndex = this.index >= 0 ? this.index : this.#scrolledIndex;
        this.#flow = nextFlow;
        if (this.book?.sections?.length) {
          if (this.#flow === "scrolled") void this.#enterScrolledMode(currentSectionIndex);
          else void this.#enterPaginatedMode(currentSectionIndex);
        }
        break;
      }
    }
  }
  #buildSpreads(book) {
    const { rendition } = book;
    const rtl = book.dir === "rtl";
    const ltr = !rtl;
    if (rendition?.spread === "none") return book.sections.map((section) => ({ center: section }));

    return book.sections.reduce(
      (arr, section, i) => {
        const last = arr[arr.length - 1];
        const { pageSpread } = section;
        const newSpread = () => {
          const spread = {};
          arr.push(spread);
          return spread;
        };
        if (pageSpread === "center") {
          const spread = last.left || last.right ? newSpread() : last;
          spread.center = section;
        } else if (pageSpread === "left") {
          const spread = last.center || last.left || (ltr && i) ? newSpread() : last;
          spread.left = section;
        } else if (pageSpread === "right") {
          const spread = last.center || last.right || (rtl && i) ? newSpread() : last;
          spread.right = section;
        } else if (ltr) {
          if (last.center || last.right) newSpread().left = section;
          else if (last.left || !i) last.right = section;
          else last.left = section;
        } else {
          if (last.center || last.left) newSpread().right = section;
          else if (last.right || !i) last.left = section;
          else last.right = section;
        }
        return arr;
      },
      [{}],
    );
  }
  async #applySpreadChange(value) {
    if (!this.book?.sections?.length) return;
    if (this.book.rendition) this.book.rendition.spread = value;
    if (this.#flow === "scrolled") return;

    const currentSection = this.book.sections[this.index] ?? this.book.sections[0];
    this.#spreads = this.#buildSpreads(this.book);
    const target = currentSection ? this.getSpreadOf(currentSection) : null;
    this.#index = -1;
    await this.goToSpread(
      target?.index ?? 0,
      target?.side ?? (this.rtl ? "right" : "left"),
      "layout",
    );
  }
  async #createFrame({ index, src: srcOption }, parent = this.#root) {
    const srcOptionIsString = typeof srcOption === "string";
    const src = srcOptionIsString ? srcOption : srcOption?.src;
    const onZoom = srcOptionIsString ? null : srcOption?.onZoom;
    const element = document.createElement("div");
    element.setAttribute("dir", "ltr");
    const iframe = document.createElement("iframe");
    if (typeof index === "number" && index >= 0) {
      iframe.dataset.sectionIndex = String(index);
    }
    element.append(iframe);
    Object.assign(iframe.style, {
      border: "0",
      display: "none",
      overflow: "hidden",
    });
    // `allow-scripts` is needed for events because of WebKit bug
    // https://bugs.webkit.org/show_bug.cgi?id=218086
    iframe.setAttribute("sandbox", "allow-same-origin allow-scripts");
    iframe.setAttribute("scrolling", "no");
    iframe.setAttribute("part", "filter");
    parent.append(element);
    if (!src) return { blank: true, element, iframe };
    return new Promise((resolve) => {
      iframe.addEventListener(
        "load",
        () => {
          const doc = iframe.contentDocument;
          if (srcOption?.viewport) {
            const { width, height } = srcOption.viewport;
            doc.querySelector('meta[name="viewport"]')?.setAttribute("content", `width=${width}, height=${height}`);
          }
          this.dispatchEvent(new CustomEvent("load", { detail: { doc, index } }));
          const { width, height } = getViewport(doc, this.defaultViewport);
          resolve({
            element,
            iframe,
            width: Number.parseFloat(width),
            height: Number.parseFloat(height),
            onZoom,
          });
        },
        { once: true },
      );
      iframe.src = src;
    });
  }
  #gutter;
  #scrollbarWidth() {
    if (this.#gutter === undefined) {
      const probe = document.createElement("div");
      probe.style.cssText = "position:absolute;visibility:hidden;width:100px;height:100px;overflow:scroll";
      this.#root.append(probe);
      this.#gutter = probe.offsetWidth - probe.clientWidth;
      probe.remove();
    }
    return this.#gutter;
  }
  #applyFrameScale(frame, scale, fallbackWidth = 0, fallbackHeight = 0) {
    const { element, iframe, width, height, blank, onZoom } = frame;
    if (!iframe) return;
    if (onZoom) onZoom({ doc: iframe.contentDocument, scale });
    const iframeScale = onZoom ? scale : 1;
    Object.assign(iframe.style, {
      width: `${width * iframeScale}px`,
      height: `${height * iframeScale}px`,
      transform: onZoom ? "none" : `scale(${scale})`,
      transformOrigin: "top left",
      display: blank ? "none" : "block",
    });
    Object.assign(element.style, {
      width: `${(width ?? fallbackWidth) * scale}px`,
      height: `${(height ?? fallbackHeight) * scale}px`,
      overflow: "hidden",
      display: "block",
      flexShrink: "0",
      marginBlock: "auto",
    });
  }
  #render(side = this.#side) {
    if (this.#flow === "scrolled") {
      this.#renderScrolled();
      return;
    }
    if (!side) return;
    const left = this.#left ?? {};
    const right = this.#center ?? this.#right ?? {};
    const target = side === "left" ? left : right;
    const { width, height } = this.getBoundingClientRect();
    const portrait = this.spread !== "both" && this.spread !== "portrait" && height > width;
    this.#portrait = portrait;
    const blankWidth = left.width ?? right.width ?? 0;
    const blankHeight = left.height ?? right.height ?? 0;

    const single = portrait || this.#center;
    const pageWidth = single ? target.width ?? blankWidth : (left.width ?? blankWidth) + (right.width ?? blankWidth);
    const pageHeight = single ? target.height ?? blankHeight : Math.max(left.height ?? blankHeight, right.height ?? blankHeight);
    if (!pageWidth || !pageHeight || !width || !height) return;
    const pageFit = Math.min(width / pageWidth, height / pageHeight);
    // Reserve the actual platform scrollbar width only when width-fit overflows vertically.
    const widthFit = (width - (pageHeight * width / pageWidth > height + 0.5 ? this.#scrollbarWidth() : 0)) / pageWidth;
    const fitScale = this.#zoom === "fit-width" ? widthFit : pageFit;
    this.#fitFactors = [pageFit / fitScale, widthFit / fitScale];
    const scale =
      typeof this.#zoom === "number" && !Number.isNaN(this.#zoom)
        ? this.#zoom
        : fitScale * this.#zoomFactor;

    const transform = (frame) => {
      if (!frame.iframe) return;
      if (portrait && frame !== target) { frame.element.style.display = "none"; return; }
      this.#applyFrameScale(frame, scale, blankWidth, blankHeight);
    };
    if (this.#center) {
      transform(this.#center);
    } else {
      transform(left);
      transform(right);
    }
  }
  async #showSpread({ left, right, center, side }) {
    this.#root.replaceChildren();
    this.#left = null;
    this.#right = null;
    this.#center = null;
    if (center) {
      this.#center = await this.#createFrame(center);
      this.#side = "center";
      this.#render();
    } else {
      this.#left = await this.#createFrame(left);
      this.#right = await this.#createFrame(right);
      this.#side = this.#left.blank ? "right" : this.#right.blank ? "left" : side;
      this.#render();
    }
  }
  #goLeft() {
    if (this.#center || this.#left?.blank) return;
    if (this.#portrait && this.#left?.element?.style?.display === "none") {
      this.#side = "left";
      this.#render();
      this.#reportLocation("page");
      return true;
    }
  }
  #goRight() {
    if (this.#center || this.#right?.blank) return;
    if (this.#portrait && this.#right?.element?.style?.display === "none") {
      this.#side = "right";
      this.#render();
      this.#reportLocation("page");
      return true;
    }
  }
  open(book) {
    this.book = book;
    const { rendition } = book;
    this.spread = rendition?.spread;
    this.defaultViewport = rendition?.viewport;

    const rtl = book.dir === "rtl";
    this.rtl = rtl;

    this.#spreads = this.#buildSpreads(book);
    if (this.#flow === "scrolled" && book?.sections?.length) {
      void this.#enterScrolledMode(0);
    }
  }
  get index() {
    if (this.#flow === "scrolled") {
      return this.book?.sections?.length
        ? Math.max(0, Math.min(this.#scrolledIndex, this.book.sections.length - 1))
        : -1;
    }
    const spread = this.#spreads[this.#index];
    if (!spread) return -1;
    const section =
      spread?.center ??
      (this.#side === "left" ? (spread.left ?? spread.right) : (spread.right ?? spread.left));
    return this.book.sections.indexOf(section);
  }
  #reportLocation(reason) {
    this.dispatchEvent(
      new CustomEvent("relocate", {
        detail: { reason, range: null, index: this.index, fraction: 0, size: 1 },
      }),
    );
  }
  getSpreadOf(section) {
    const spreads = this.#spreads;
    for (let index = 0; index < spreads.length; index++) {
      const { left, right, center } = spreads[index];
      if (left === section) return { index, side: "left" };
      if (right === section) return { index, side: "right" };
      if (center === section) return { index, side: "center" };
    }
  }
  #navigation = Promise.resolve();
  #navigationSeq = 0;
  goToSpread(index, side, reason) {
    if (this.#flow === "scrolled") {
      const spread = this.#spreads?.[index];
      const section = spread?.center ?? spread?.left ?? spread?.right;
      const sectionIdx = section ? this.book.sections.indexOf(section) : -1;
      return sectionIdx >= 0 ? this.#goToScrolledIndex(sectionIdx, reason ?? "page") : Promise.resolve();
    }
    const seq = ++this.#navigationSeq;
    const isStale = () => seq !== this.#navigationSeq || this.#flow === "scrolled";
    const waitPrevious = Promise.race([
      this.#navigation,
      new Promise((resolve) => setTimeout(resolve, 6000)),
    ]);
    const move = waitPrevious.then(() => {
      if (isStale()) return;
      return this.#displaySpread(index, side, reason, isStale);
    });
    this.#navigation = move.catch(() => {});
    return move;
  }
  async #displaySpread(index, side, reason, isStale) {
    if (index < 0 || index > this.#spreads.length - 1) return;
    if (index === this.#index) {
      const spread = this.#spreads[index];
      if (side && spread[side] && side !== this.#side) {
        this.#side = side;
        this.#render();
        this.#reportLocation(reason ?? "page");
      }
      return;
    }
    const spread = this.#spreads[index];
    if (spread.center) {
      const targetIndex = this.book.sections.indexOf(spread.center);
      const src = await spread.center?.load?.();
      if (isStale?.()) return;
      this.#index = index;
      await this.#showSpread({ center: { index: targetIndex, src } });
    } else {
      const indexL = this.book.sections.indexOf(spread.left);
      const indexR = this.book.sections.indexOf(spread.right);
      const [srcL, srcR] = await Promise.all([spread.left?.load?.(), spread.right?.load?.()]);
      if (isStale?.()) return;
      const left = { index: indexL, src: srcL };
      const right = { index: indexR, src: srcR };
      this.#index = index;
      await this.#showSpread({ left, right, side });
    }
    this.#reportLocation(reason);
  }
  async select(target) {
    await this.goTo(target);
    // TODO
  }
  async goTo(target) {
    const { book } = this;
    const resolved = await target;
    if (!resolved || typeof resolved.index !== "number") return;
    if (this.#flow === "scrolled") {
      await this.#goToScrolledIndex(resolved.index, "page");
      return;
    }
    const section = book.sections[resolved.index];
    if (!section) return;
    const spread = this.getSpreadOf(section);
    if (!spread) return;
    const { index, side } = spread;
    await this.goToSpread(index, side);
  }
  async next(distance) {
    if (this.#flow === "scrolled") {
      if (typeof distance === "number" && distance > 0) {
        this.scrollBy({ top: distance, behavior: "smooth" });
        return;
      }
      const nextIndex = Math.min((this.book?.sections?.length ?? 1) - 1, this.#scrolledIndex + 1);
      if (nextIndex !== this.#scrolledIndex) await this.#goToScrolledIndex(nextIndex, "page");
      return;
    }
    const s = this.rtl ? this.#goLeft() : this.#goRight();
    if (!s) return this.goToSpread(this.#index + 1, this.rtl ? "right" : "left", "page");
  }
  async prev(distance) {
    if (this.#flow === "scrolled") {
      if (typeof distance === "number" && distance > 0) {
        this.scrollBy({ top: -distance, behavior: "smooth" });
        return;
      }
      const prevIndex = Math.max(0, this.#scrolledIndex - 1);
      if (prevIndex !== this.#scrolledIndex) await this.#goToScrolledIndex(prevIndex, "page");
      return;
    }
    const s = this.rtl ? this.#goRight() : this.#goLeft();
    if (!s) return this.goToSpread(this.#index - 1, this.rtl ? "left" : "right", "page");
  }
  #teardownScrolled() {
    this.#scrolledEpoch++;
    if (this.#scrolledSyncRaf) {
      cancelAnimationFrame(this.#scrolledSyncRaf);
      this.#scrolledSyncRaf = 0;
    }
    if (this.#scrolledHandler) {
      this.removeEventListener("scroll", this.#scrolledHandler);
      this.#scrolledHandler = null;
    }
    for (const slot of this.#scrolledSlots) this.#evictScrolledSlot(slot);
    this.#scrolledContainer?.remove();
    this.#scrolledContainer = null;
    this.#scrolledSlots = [];
  }
  async #enterScrolledMode(targetIndex = 0) {
    const sections = this.book?.sections ?? [];
    this.#left = null;
    this.#right = null;
    this.#center = null;
    this.#index = -1;
    this.#teardownScrolled();
    this.#root.replaceChildren();
    if (!sections.length) return;

    const list = document.createElement("div");
    list.className = "fxl-scroll-list";
    list.setAttribute("part", "scroll-list");

    const defaultW = Number.parseFloat(this.defaultViewport?.width) || 1000;
    const defaultH = Number.parseFloat(this.defaultViewport?.height) || 1414;
    const fragment = document.createDocumentFragment();
    const slots = sections.map((section, index) => {
      const wrapper = document.createElement("div");
      wrapper.className = "fxl-scroll-slot";
      wrapper.dataset.sectionIndex = String(index);
      fragment.append(wrapper);
      return { index, section, wrapper, width: defaultW, height: defaultH, scale: 1, frame: null, loading: null };
    });
    list.append(fragment);
    this.#root.append(list);
    this.#scrolledContainer = list;
    this.#scrolledSlots = slots;

    const safeTarget = Math.max(0, Math.min(targetIndex, slots.length - 1));
    this.#scrolledIndex = safeTarget;
    this.#scrolledLastReportIndex = safeTarget;

    this.#scrolledHandler = () => this.#scheduleScrolledSync();
    this.addEventListener("scroll", this.#scrolledHandler, { passive: true });

    this.#renderScrolled(true);
    await this.#goToScrolledIndex(safeTarget, "layout");
  }
  async #enterPaginatedMode(targetIndex = 0) {
    this.#teardownScrolled();
    this.#root.replaceChildren();
    if (!this.book?.sections?.length) return;
    this.#spreads = this.#buildSpreads(this.book);
    const section = this.book.sections[targetIndex] ?? this.book.sections[0];
    const target = section ? this.getSpreadOf(section) : null;
    this.#index = -1;
    await this.goToSpread(
      target?.index ?? 0,
      target?.side ?? (this.rtl ? "right" : "left"),
      "layout",
    );
  }
  #computeSlotScale(slot, availW, availH) {
    const pageFit = Math.min(availW / slot.width, availH / slot.height);
    const widthFit = availW / slot.width;
    const fitScale = this.#zoom === "fit-width" ? widthFit : pageFit;
    const baseScale = typeof this.#zoom === "number" && !Number.isNaN(this.#zoom) ? this.#zoom : fitScale;
    return baseScale * this.#zoomFactor;
  }
  #renderScrolled(skipScrollAnchor = false) {
    if (!this.#scrolledSlots.length) return;
    const { width, height } = this.getBoundingClientRect();
    if (!width || !height) return;

    const anchorSlot = !skipScrollAnchor ? this.#scrolledSlots[this.#scrolledIndex] : null;
    const rel = anchorSlot?.wrapper?.offsetHeight
      ? (this.scrollTop - anchorSlot.wrapper.offsetTop) / anchorSlot.wrapper.offsetHeight
      : 0;

    const availW = Math.max(120, width - 32 - this.#scrollbarWidth());
    const availH = Math.max(120, height - 32);
    const refSlot = this.#scrolledSlots[this.#scrolledIndex] ?? this.#scrolledSlots[0];
    const refPageFit = Math.min(availW / refSlot.width, availH / refSlot.height);
    const refWidthFit = availW / refSlot.width;
    const refFitScale = this.#zoom === "fit-width" ? refWidthFit : refPageFit;
    this.#fitFactors = [refPageFit / refFitScale, refWidthFit / refFitScale];

    for (const slot of this.#scrolledSlots) {
      const scale = this.#computeSlotScale(slot, availW, availH);
      slot.scale = scale;
      slot.wrapper.style.width = `${slot.width * scale}px`;
      slot.wrapper.style.height = `${slot.height * scale}px`;
      if (slot.frame) this.#applyFrameScale(slot.frame, scale, slot.width, slot.height);
    }

    if (anchorSlot?.wrapper) {
      const nextTop = Math.max(0, anchorSlot.wrapper.offsetTop + rel * anchorSlot.wrapper.offsetHeight);
      if (Math.abs(this.scrollTop - nextTop) > 1) this.scrollTop = nextTop;
    }
    this.#scheduleScrolledSync();
  }
  #scheduleScrolledSync() {
    if (this.#scrolledSyncRaf || this.#flow !== "scrolled") return;
    this.#scrolledSyncRaf = requestAnimationFrame(() => {
      this.#scrolledSyncRaf = 0;
      if (this.#flow === "scrolled") this.#syncScrolledWindow();
    });
  }
  #syncScrolledWindow() {
    const slots = this.#scrolledSlots;
    if (!slots.length) return;
    const viewTop = this.scrollTop;
    const viewBottom = viewTop + this.clientHeight;
    const preloadBefore = Math.max(400, this.clientHeight * 0.9);
    const preloadAfter = Math.max(600, this.clientHeight * 1.4);
    const focusY = viewTop + Math.min(this.clientHeight * 0.35, 220);

    let firstVisible = -1;
    let lastVisible = -1;
    let activeIdx = this.#scrolledIndex;
    let bestDist = Infinity;

    for (let i = 0; i < slots.length; i++) {
      const { wrapper } = slots[i];
      const top = wrapper.offsetTop;
      const bottom = top + wrapper.offsetHeight;
      if (bottom >= viewTop - preloadBefore && top <= viewBottom + preloadAfter) {
        if (firstVisible === -1) firstVisible = i;
        lastVisible = i;
      }
      const dist = focusY < top ? top - focusY : focusY > bottom ? focusY - bottom : 0;
      if (dist < bestDist) {
        bestDist = dist;
        activeIdx = i;
      }
    }

    if (activeIdx !== this.#scrolledIndex) this.#scrolledIndex = activeIdx;
    if (activeIdx !== this.#scrolledLastReportIndex) {
      this.#scrolledLastReportIndex = activeIdx;
      this.#reportLocation("scroll");
    }

    if (firstVisible === -1) return;
    const keepStart = Math.max(0, firstVisible - 2);
    const keepEnd = Math.min(slots.length - 1, lastVisible + 2);
    for (let i = 0; i < slots.length; i++) {
      if (i < keepStart || i > keepEnd) this.#evictScrolledSlot(slots[i]);
    }
    const epoch = this.#scrolledEpoch;
    for (let i = firstVisible; i <= lastVisible; i++) {
      void this.#mountScrolledSlot(slots[i], epoch);
    }
  }
  #evictScrolledSlot(slot) {
    if (!slot.frame) return;
    try {
      slot.frame.iframe.src = "about:blank";
    } catch {}
    slot.frame.element.remove();
    slot.frame = null;
    slot.loading = null;
  }
  #mountScrolledSlot(slot, epoch) {
    if (slot.frame) return Promise.resolve(slot.frame);
    if (slot.loading) return slot.loading;
    const run = (async () => {
      const src = await slot.section?.load?.();
      if (epoch !== this.#scrolledEpoch || this.#flow !== "scrolled") return null;
      const frame = await this.#createFrame({ index: slot.index, src }, slot.wrapper);
      if (epoch !== this.#scrolledEpoch || this.#flow !== "scrolled") {
        try { frame?.iframe && (frame.iframe.src = "about:blank"); } catch {}
        frame?.element?.remove();
        return null;
      }
      slot.frame = frame;
      if (frame && frame.width > 0 && frame.height > 0 &&
        (Math.abs(frame.width - slot.width) > 0.5 || Math.abs(frame.height - slot.height) > 0.5)) {
        const { width, height } = this.getBoundingClientRect();
        if (width > 0 && height > 0) {
          const prevTop = slot.wrapper.offsetTop;
          const oldH = slot.wrapper.offsetHeight;
          slot.width = frame.width;
          slot.height = frame.height;
          const availW = Math.max(120, width - 32 - this.#scrollbarWidth());
          const availH = Math.max(120, height - 32);
          slot.scale = this.#computeSlotScale(slot, availW, availH);
          slot.wrapper.style.width = `${slot.width * slot.scale}px`;
          slot.wrapper.style.height = `${slot.height * slot.scale}px`;
          if (prevTop < this.scrollTop) this.scrollTop += slot.wrapper.offsetHeight - oldH;
        }
      }
      if (frame) this.#applyFrameScale(frame, slot.scale, slot.width, slot.height);
      return frame;
    })().finally(() => {
      if (slot.loading === run) slot.loading = null;
    });
    slot.loading = run;
    return run;
  }
  async #goToScrolledIndex(targetIndex, reason = "page") {
    const slots = this.#scrolledSlots;
    if (!slots.length) return;
    const index = Math.max(0, Math.min(targetIndex, slots.length - 1));
    const slot = slots[index];
    const navSeq = ++this.#scrolledNavSeq;
    this.#scrolledIndex = index;
    this.#scrolledLastReportIndex = index;
    const pad = slot.wrapper.offsetHeight < this.clientHeight - 32
      ? Math.max(16, (this.clientHeight - slot.wrapper.offsetHeight) * 0.3)
      : 16;
    this.scrollTop = Math.max(0, slot.wrapper.offsetTop - pad);
    const epoch = this.#scrolledEpoch;
    await this.#mountScrolledSlot(slot, epoch);
    if (epoch !== this.#scrolledEpoch || navSeq !== this.#scrolledNavSeq || this.#flow !== "scrolled") return;
    // Re-align scrollTop in case loading changed natural page size of preceding slots.
    const nextPad = slot.wrapper.offsetHeight < this.clientHeight - 32
      ? Math.max(16, (this.clientHeight - slot.wrapper.offsetHeight) * 0.3)
      : 16;
    this.scrollTop = Math.max(0, slot.wrapper.offsetTop - nextPad);
    this.#syncScrolledWindow();
    this.#reportLocation(reason);
  }
  getContents() {
    return Array.from(this.#root.querySelectorAll("iframe"), (frame) => {
      const parsedIndex = frame.dataset.sectionIndex
        ? Number.parseInt(frame.dataset.sectionIndex, 10)
        : undefined;
      const visible =
        frame.style.display !== "none" && frame.parentElement?.style.display !== "none";
      return {
        doc: frame.contentDocument,
        index: Number.isFinite(parsedIndex) ? parsedIndex : undefined,
        visible,
      };
    });
  }
  destroy() {
    this.#observer.unobserve(this);
    this.#teardownScrolled();
  }
}

if (!customElements.get("foliate-fxl")) customElements.define("foliate-fxl", FixedLayout);
