// Isolated-world content script: adds a GIF button to YouTube's comment boxes,
// shows the picker, attaches the chosen GIF to the box, and when the user posts
// hands it to the page-world hook (main.js) by submitting a one-time marker
// through YouTube's own comment box.
(() => {
  const TAKEOVER = 'gcfy-takeover';
  const RELEASED = 'gcfy-released';
  const HS_STORAGE_KEY = 'gcfyHandshakeMode';

  let handshakeMode = true;
  const handshakeLog = [];

  chrome.storage.local.get(HS_STORAGE_KEY).then((res) => {
    if (typeof res[HS_STORAGE_KEY] === 'boolean') handshakeMode = res[HS_STORAGE_KEY];
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[HS_STORAGE_KEY] && typeof changes[HS_STORAGE_KEY].newValue === 'boolean') {
      handshakeMode = changes[HS_STORAGE_KEY].newValue;
      console.info(`[GCFY Handshake Mode] ${handshakeMode ? 'ENABLED' : 'DISABLED'}`);
    }
  });

  function hsTrace(phase, detail = {}) {
    const entry = {
      t: new Date().toISOString(),
      relMs: Math.round(performance.now()),
      phase,
      ...detail,
    };
    handshakeLog.push(entry);
    if (handshakeLog.length > 500) handshakeLog.shift();
    if (!handshakeMode) return;
    console.log(`%c[GCFY HS] ${phase}`, 'color:#3ea6ff;font-weight:600', detail);
  }

  window.__gcfyHandshake = {
    enable(on = true) {
      handshakeMode = Boolean(on);
      chrome.storage.local.set({ [HS_STORAGE_KEY]: handshakeMode }).catch(() => {});
      console.info(`[GCFY Handshake Mode] ${handshakeMode ? 'ENABLED' : 'DISABLED'}`);
    },
    dump() {
      console.table(handshakeLog.map(({ t, relMs, phase, ...rest }) => ({
        t,
        relMs,
        phase,
        nonce: rest.nonce || '',
        info: JSON.stringify(rest),
      })));
      return handshakeLog;
    },
    clear() {
      handshakeLog.length = 0;
    },
  };

  const life = new AbortController();
  const { signal } = life;
  let retired = false;

  const BOX_SCOPE = 'ytd-comment-simplebox-renderer, ytd-comment-thread-renderer';
  const POST_DIALOG = 'ytd-backstage-post-dialog-renderer';
  const PICKER_W = 340;
  const PICKER_H = 420;
  const SEARCH_DEBOUNCE_MS = 350;
  const ARM_TIMEOUT_MS = 1500;
  const SUBMIT_GRACE_MS = 4000;
  const RESULT_TIMEOUT_MS = 60000;
  const CHECK_TIMEOUT_MS = 5000;
  const NO_FAVORITES = 'No favorites yet. Point at a GIF and click its star.';

  const PICKER_CSS = `
    :host { all: initial; position: fixed; z-index: 2147483647; }
    .panel {
      --bg: #fff; --fg: #0f0f0f; --muted: #606060; --line: rgba(0,0,0,.12); --field: rgba(0,0,0,.05); --accent: #065fd4; --err: #c00;
      --thumb: rgba(0,0,0,.25); --thumb-hover: rgba(0,0,0,.45);
      box-sizing: border-box; display: flex; flex-direction: column;
      width: ${PICKER_W}px; background: var(--bg); color: var(--fg);
      border: 1px solid var(--line); border-radius: 12px; overflow: hidden;
      box-shadow: 0 8px 28px rgba(0,0,0,.35);
      font: 13px/1.4 Roboto, Arial, sans-serif;
    }
    .panel[data-dark] {
      --bg: #212121; --fg: #f1f1f1; --muted: #aaa; --line: rgba(255,255,255,.14); --field: rgba(255,255,255,.08); --accent: #3ea6ff; --err: #ff7b7b;
      --thumb: rgba(255,255,255,.25); --thumb-hover: rgba(255,255,255,.45);
    }
    .search { flex: none; display: flex; gap: 6px; padding: 8px; border-bottom: 1px solid var(--line); }
    input {
      box-sizing: border-box; flex: 1; min-width: 0; height: 34px; padding: 0 12px;
      border: 1px solid transparent; border-radius: 17px; outline: none;
      background: var(--field); color: var(--fg); font: inherit;
    }
    input:focus { border-color: var(--accent); }
    input::placeholder { color: var(--muted); }
    .fav-tab {
      flex: none; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 50%;
      background: var(--field); color: var(--muted); font: 16px/1 Arial, sans-serif; cursor: pointer;
    }
    .fav-tab[aria-pressed="true"] { background: var(--accent); color: var(--bg); }
    .fav-tab:focus-visible, .star:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .update {
      flex: none; display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px;
      border-bottom: 1px solid var(--line); color: var(--fg);
    }
    .update[hidden] { display: none; }
    .update span { flex: 1; min-width: 0; }
    .update a { color: var(--accent); font-weight: 500; text-decoration: none; }
    .update a:hover { text-decoration: underline; }
    .update button {
      flex: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%;
      background: transparent; color: var(--muted); font: 16px/1 Arial, sans-serif; cursor: pointer;
    }
    .update button:hover { background: var(--field); }
    .update a:focus-visible, .update button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .status { flex: none; padding: 6px 12px 0; color: var(--muted); }
    .status:empty { display: none; }
    .status[data-kind="error"] { color: var(--err); }
    .grid {
      flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; padding: 8px 2px 8px 8px;
      display: flex; align-items: flex-start; gap: 6px;
      scrollbar-gutter: stable;
    }
    .grid::-webkit-scrollbar { width: 12px; }
    .grid::-webkit-scrollbar-track { background: transparent; }
    .grid::-webkit-scrollbar-thumb {
      border: 3px solid transparent; border-radius: 6px;
      background: var(--thumb); background-clip: content-box;
    }
    .grid::-webkit-scrollbar-thumb:hover { background: var(--thumb-hover); background-clip: content-box; }
    @supports not selector(::-webkit-scrollbar) {
      .grid { scrollbar-width: thin; scrollbar-color: var(--thumb) transparent; padding-right: 8px; }
    }
    .col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
    .tile {
      display: block; width: 100%; margin: 0; padding: 0; border: 0; border-radius: 8px;
      overflow: hidden; background: var(--field); cursor: pointer;
    }
    .tile:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .tile:hover img { opacity: .82; }
    .tile img { display: block; width: 100%; height: auto; }
    .cell { position: relative; }
    .star {
      position: absolute; top: 4px; right: 4px; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 50%;
      background: rgba(0,0,0,.6); color: #fff; font: 16px/1 Arial, sans-serif; cursor: pointer; opacity: 0;
    }
    .cell:hover .star, .star:focus-visible, .star[aria-pressed="true"] { opacity: 1; }
    .star[aria-pressed="true"] { color: #ffd45c; }
  `;

  // ---------------------------------------------------------------- page hook

  const fromMain = new Map(); // nonce -> callback(msg)

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const msg = e.data;
    if (!msg || msg.gcfy !== 'to-content' || typeof msg.nonce !== 'string') return;
    hsTrace('main->content', { nonce: msg.nonce, msg });
    const cb = fromMain.get(msg.nonce);
    if (cb) cb(msg);
    else hsTrace('main->content:unmatched_nonce', { nonce: msg.nonce, msg });
  });

  const toMain = (msg) => {
    hsTrace('content->main', { nonce: msg?.nonce, msg });
    window.postMessage({ gcfy: 'to-main', ...msg }, location.origin);
  };

  function newNonce() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // -------------------------------------------------------- lifecycle & adopt

  const attachments = new Map(); // ytd-commentbox -> { gif, chip, status, observer, posting, greyed }
  let passThrough = false;

  function release(box) {
    const att = attachments.get(box);
    if (!att) return;
    hsTrace('lifecycle:release', { gifId: att.gif?.id });
    detach(box, true);
  }

  document.addEventListener(TAKEOVER, () => {
    if (retired) return;
    retired = true;
    hsTrace('lifecycle:retired_by_takeover');
    life.abort();
    scanner.disconnect();
    chrome.storage.onChanged.removeListener(onStorage);
    if (picker.open) closePicker();
    for (const [box, att] of attachments.entries()) {
      if (att.posting) {
        att.chip.removeAttribute('data-busy');
        document.addEventListener(RELEASED, () => {
          if (!attachments.has(box)) attachTo(box, att.gif, {
            greyed: att.greyed,
            status: att.status.textContent,
            kind: att.status.dataset.kind,
          });
        }, { once: true });
      }
    }
  }, { once: true });

  // Retire any older copy before removing leftover buttons/pickers.
  document.dispatchEvent(new CustomEvent(TAKEOVER));
  hsTrace('lifecycle:boot', { url: location.href });

  // ------------------------------------------------------------- GIF buttons

  function addButton(box) {
    if (box.querySelector('.gcfy-btn')) return;
    if (!box.closest(BOX_SCOPE) || box.closest(POST_DIALOG)) return;
    const footer = box.querySelector('#footer');
    if (!footer) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gcfy-btn';
    btn.title = 'Add a GIF';
    btn.setAttribute('aria-label', 'Add a GIF');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (picker.open && picker.anchor === btn) closePicker();
      else openPicker(btn, box);
    });
    const emoji = footer.querySelector('#emoji-button');
    if (emoji && emoji.parentElement === footer) emoji.after(btn);
    else footer.prepend(btn);
  }

  let scanQueued = false;
  function scan() {
    scanQueued = false;
    if (retired) return;
    for (const box of document.querySelectorAll('ytd-commentbox')) addButton(box);
    adoptChips();
  }

  const scanner = new MutationObserver(() => {
    if (scanQueued || retired) return;
    scanQueued = true;
    requestAnimationFrame(scan);
  });
  scanner.observe(document.documentElement, { childList: true, subtree: true });

  for (const el of document.querySelectorAll('.gcfy-btn, [data-gcfy-picker]')) el.remove();
  scan();

  // ------------------------------------------------------------------ picker

  const picker = {
    open: false,
    host: null,
    anchor: null,
    box: null,
    els: null,
    seq: 0,
    timer: 0,
    gifs: [],
    nonce: null,
    favorites: [],
    showingFavorites: false,
    updateAsked: false,
  };

  function buildPicker() {
    const host = document.createElement('div');
    host.setAttribute('data-gcfy-picker', '');
    host.setAttribute('popover', 'manual');
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = PICKER_CSS;

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Choose a GIF');

    const search = document.createElement('div');
    search.className = 'search';
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Search Tenor or paste a Tenor link';
    input.setAttribute('aria-label', 'Search Tenor or paste a Tenor link');
    input.autocomplete = 'off';
    input.spellcheck = false;
    const favTab = document.createElement('button');
    favTab.type = 'button';
    favTab.className = 'fav-tab';
    favTab.textContent = '★';
    favTab.title = 'Favorites';
    favTab.setAttribute('aria-label', 'Favorites');
    favTab.setAttribute('aria-pressed', 'false');
    search.append(input, favTab);

    const update = document.createElement('div');
    update.className = 'update';
    update.hidden = true;
    const updateText = document.createElement('span');
    const updateLink = document.createElement('a');
    updateLink.target = '_blank';
    updateLink.rel = 'noopener noreferrer';
    updateLink.textContent = 'Download';
    const updateClose = document.createElement('button');
    updateClose.type = 'button';
    updateClose.textContent = '×';
    updateClose.title = 'Hide until the next version';
    updateClose.setAttribute('aria-label', 'Hide until the next version');
    update.append(updateText, updateLink, updateClose);

    const status = document.createElement('div');
    status.className = 'status';
    status.setAttribute('role', 'status');

    const grid = document.createElement('div');
    grid.className = 'grid';

    panel.append(search, update, status, grid);
    root.append(style, panel);

    input.addEventListener('input', () => {
      clearTimeout(picker.timer);
      picker.timer = setTimeout(() => load(input.value), SEARCH_DEBOUNCE_MS);
    });
    favTab.addEventListener('click', () => {
      if (picker.showingFavorites) { load(input.value); return; }
      clearTimeout(picker.timer);
      picker.seq++;
      setFavoritesView(true);
      renderFavorites(false);
    });
    grid.addEventListener('click', (e) => {
      const star = e.target.closest('.star');
      const tile = e.target.closest('.tile');
      if (star) toggleFavorite(picker.gifs[Number(star.dataset.index)]);
      else if (tile) attach(picker.gifs[Number(tile.dataset.index)]);
    });

    updateClose.addEventListener('click', () => {
      update.hidden = true;
      chrome.storage.local.set({ dismissedUpdate: update.dataset.version }).catch(() => {});
      input.focus();
    });

    window.addEventListener('resize', place, { signal });
    window.addEventListener('scroll', place, { capture: true, passive: true, signal });

    picker.host = host;
    picker.els = { panel, input, status, grid, favTab, update, updateText, updateLink };
  }

  async function showUpdate() {
    if (picker.updateAsked) return;
    picker.updateAsked = true;
    let release = null;
    try {
      const [reply, { dismissedUpdate }] = await Promise.all([
        chrome.runtime.sendMessage({ type: 'update' }),
        chrome.storage.local.get('dismissedUpdate'),
      ]);
      hsTrace('content->sw:update', { reply, dismissedUpdate });
      release = reply && reply.ok && reply.release && reply.release.version !== dismissedUpdate ? reply.release : null;
    } catch (e) {
      hsTrace('content->sw:update_error', { error: String(e) });
    }
    if (!release) return;
    const { update, updateText, updateLink } = picker.els;
    update.dataset.version = release.version;
    updateText.textContent = `Desktop GIFs ${release.version} is out.`;
    updateLink.href = release.url;
    update.hidden = false;
  }

  function setStatus(text, kind) {
    picker.els.status.textContent = text || '';
    if (kind) picker.els.status.dataset.kind = kind;
    else delete picker.els.status.dataset.kind;
  }

  function place() {
    if (!picker.open || !picker.host) return;
    if (!picker.anchor || !picker.anchor.isConnected) { closePicker(); return; }
    const r = picker.anchor.getBoundingClientRect();
    const h = Math.min(PICKER_H, innerHeight - 16);
    picker.els.panel.style.height = `${h}px`;
    let top = r.top - h - 8;
    if (top < 8) top = Math.min(r.bottom + 8, innerHeight - h - 8);
    const left = Math.min(Math.max(8, r.left), innerWidth - PICKER_W - 8);
    picker.host.style.top = `${Math.max(8, top)}px`;
    picker.host.style.left = `${Math.max(8, left)}px`;
  }

  function openPicker(anchor, box) {
    if (!picker.host) buildPicker();
    if (picker.open) closePicker();
    picker.open = true;
    picker.anchor = anchor;
    picker.box = box;
    anchor.setAttribute('aria-expanded', 'true');
    picker.els.panel.toggleAttribute('data-dark', document.documentElement.hasAttribute('dark'));
    box.append(picker.host);
    try {
      if (typeof picker.host.showPopover === 'function' && !picker.host.matches(':popover-open')) {
        picker.host.showPopover();
      }
    } catch (err) {
      hsTrace('picker:showPopover_fallback', { error: String(err) });
    }
    place();
    picker.els.input.focus();
    load(picker.els.input.value);
    showUpdate();
  }

  function closePicker() {
    if (!picker.open) return;
    picker.open = false;
    clearTimeout(picker.timer);
    picker.seq++;
    if (picker.anchor) picker.anchor.setAttribute('aria-expanded', 'false');
    if (picker.host) {
      try {
        if (typeof picker.host.hidePopover === 'function' && picker.host.matches(':popover-open')) {
          picker.host.hidePopover();
        }
      } catch (_) {}
      picker.host.remove();
    }
    if (picker.anchor && picker.anchor.isConnected) picker.anchor.focus();
  }

  const looksLikeLink = (text) => /^\d{6,20}$/.test(text) || /^(https?:\/\/)?([\w-]+\.)*tenor\.com\//i.test(text);

  async function load(raw) {
    const text = raw.trim();
    const seq = ++picker.seq;
    setFavoritesView(false);
    setStatus(text ? 'Searching…' : 'Loading…');
    const payload = !text
      ? { type: 'featured' }
      : looksLikeLink(text)
        ? { type: 'resolve', input: text }
        : { type: 'search', query: text };
    hsTrace('content->sw:load', { seq, payload });
    let reply;
    try {
      reply = await chrome.runtime.sendMessage(payload);
    } catch (e) {
      hsTrace('content->sw:load_error', { seq, error: String(e) });
      reply = { ok: false, error: 'The extension was reloaded. Refresh this page.' };
    }
    hsTrace('sw->content:load', {
      seq,
      ok: Boolean(reply && reply.ok),
      count: Array.isArray(reply?.gifs) ? reply.gifs.length : 0,
      error: reply?.error || null,
    });
    if (seq !== picker.seq || !picker.open) return;
    if (!reply || !reply.ok) {
      render([]);
      setStatus((reply && reply.error) || 'Tenor could not be reached.', 'error');
      return;
    }
    render(reply.gifs);
    setStatus(reply.gifs.length ? '' : 'No GIFs found.');
  }

  function render(gifs) {
    picker.gifs = gifs;
    const cols = [0, 1].map(() => {
      const col = document.createElement('div');
      col.className = 'col';
      return { el: col, height: 0 };
    });
    gifs.forEach((gif, i) => {
      const cell = document.createElement('div');
      cell.className = 'cell';
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tile';
      tile.dataset.index = String(i);
      tile.title = gif.title;
      const img = document.createElement('img');
      img.referrerPolicy = 'no-referrer';
      img.loading = 'lazy';
      img.src = gif.preview;
      img.alt = gif.title;
      img.width = gif.width;
      img.height = gif.height;
      tile.append(img);
      const star = document.createElement('button');
      star.type = 'button';
      star.className = 'star';
      star.dataset.index = String(i);
      setStar(star, gif);
      cell.append(tile, star);
      const col = cols[0].height <= cols[1].height ? cols[0] : cols[1];
      col.el.append(cell);
      col.height += gif.height / gif.width;
    });
    picker.els.grid.replaceChildren(...cols.map((c) => c.el));
    picker.els.grid.scrollTop = 0;
  }

  // --------------------------------------------------------------- favorites

  function setFavoritesView(on) {
    picker.showingFavorites = on;
    picker.els.favTab.setAttribute('aria-pressed', String(on));
  }

  function setStar(star, gif) {
    const on = picker.favorites.some((f) => f.id === gif.id);
    star.textContent = on ? '★' : '☆';
    star.title = on ? 'Remove from favorites' : 'Add to favorites';
    star.setAttribute('aria-label', star.title);
    star.setAttribute('aria-pressed', String(on));
  }

  function renderFavorites(keepScroll) {
    const top = keepScroll ? picker.els.grid.scrollTop : 0;
    render(picker.favorites);
    picker.els.grid.scrollTop = top;
    setStatus(picker.favorites.length ? '' : NO_FAVORITES);
  }

  function useFavorites(stored) {
    picker.favorites = (Array.isArray(stored) ? stored : []).filter((g) => g
      && typeof g.id === 'string' && typeof g.title === 'string' && typeof g.preview === 'string'
      && g.width > 0 && g.height > 0);
    if (!picker.open) return;
    if (picker.showingFavorites) renderFavorites(true);
    else for (const star of picker.els.grid.querySelectorAll('.star')) setStar(star, picker.gifs[Number(star.dataset.index)]);
  }

  chrome.storage.local.get('favorites').then((items) => useFavorites(items.favorites)).catch(() => {});
  const onStorage = (changes, area) => {
    if (area === 'local' && changes.favorites) useFavorites(changes.favorites.newValue);
  };
  chrome.storage.onChanged.addListener(onStorage);

  async function toggleFavorite(gif) {
    const rest = picker.favorites.filter((f) => f.id !== gif.id);
    try {
      await chrome.storage.local.set({ favorites: rest.length < picker.favorites.length ? rest : [gif, ...rest] });
    } catch (e) {
      setStatus('The favorite could not be saved. Refresh this page.', 'error');
    }
  }

  // ----------------------------------------------------------------- posting

  function selectRange(editor, range) {
    editor.focus();
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function appendMarker(editor, marker) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selectRange(editor, range);
    let done = false;
    try { done = document.execCommand('insertText', false, marker); } catch (e) { /* fall back below */ }
    if (!done || !editor.textContent.includes(marker)) {
      editor.append(document.createTextNode(marker));
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: marker }));
    }
  }

  function removeMarker(editor, marker) {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(marker);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + marker.length);
      selectRange(editor, range);
      let done = false;
      try { done = document.execCommand('delete', false); } catch (e) { /* fall back below */ }
      if (!done || editor.textContent.includes(marker)) {
        node.data = node.data.replace(marker, '');
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      }
      return;
    }
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // ------------------------------------------------------------- attachments

  const BUTTON_STYLES = [
    ['ytSpecButtonShapeNextDisabled', 'ytSpecButtonShapeNextMono'],
    ['yt-spec-button-shape-next--disabled', 'yt-spec-button-shape-next--mono'],
  ];
  const submitOf = (box) => box.querySelector('#submit-button button');
  const editorOf = (box) => box.querySelector('#contenteditable-root');

  function attach(gif) {
    const box = picker.box;
    const editor = box && box.isConnected && box.querySelector('#footer') && editorOf(box);
    if (!editor) {
      setStatus('The comment box was closed. Open it and try again.', 'error');
      return;
    }
    const old = attachments.get(box);
    if (old && old.posting) return;
    hsTrace('attach:gif', { gifId: gif.id, title: gif.title, contentRating: gif.contentRating });
    attachTo(box, gif);

    closePicker();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selectRange(editor, range);
  }

  function attachTo(box, gif, kept) {
    const footer = box.querySelector('#footer');
    detach(box, false);

    const chip = document.createElement('div');
    chip.className = 'gcfy-attachment';
    const frame = document.createElement('div');
    frame.className = 'gcfy-attachment-gif';
    const img = document.createElement('img');
    img.referrerPolicy = 'no-referrer';
    img.src = gif.preview;
    img.alt = gif.title;
    img.width = gif.width;
    img.height = gif.height;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'gcfy-attachment-remove';
    remove.textContent = '×';
    remove.title = 'Remove the GIF';
    remove.setAttribute('aria-label', 'Remove the GIF');
    remove.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!att.posting) detach(box, true);
    });
    frame.append(img, remove);
    const status = document.createElement('div');
    status.className = 'gcfy-attachment-status';
    status.setAttribute('role', 'status');
    chip.append(frame, status);
    footer.before(chip);

    const observer = new MutationObserver(() => enableSubmit(box));
    const att = { gif, chip, status, observer, posting: false, greyed: (kept && kept.greyed) || [] };
    attachments.set(box, att);
    saveChip(att);
    if (kept) setChipStatus(att, kept.status, kept.kind);
    const submit = submitOf(box);
    if (submit) observer.observe(submit, { attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'class'] });
    enableSubmit(box);
  }

  function saveChip(att) {
    att.chip.dataset.gcfyGif = JSON.stringify({ gif: att.gif, greyed: att.greyed });
  }

  const isGif = (g) => g && typeof g.id === 'string' && /^\d{1,20}$/.test(g.id) && typeof g.title === 'string'
    && typeof g.preview === 'string' && g.width > 0 && g.height > 0;
  const isStyle = (s) => Array.isArray(s) && s.length === 2 && BUTTON_STYLES.some((b) => b[0] === s[0] && b[1] === s[1]);

  function adoptChips() {
    if (retired) return;
    for (const chip of document.querySelectorAll('.gcfy-attachment[data-gcfy-gif]:not([data-busy])')) {
      if ([...attachments.values()].some((att) => att.chip === chip)) continue;
      const box = chip.closest('ytd-commentbox');
      let saved = null;
      try { saved = JSON.parse(chip.dataset.gcfyGif); } catch (e) { /* dropped below */ }
      const status = chip.querySelector('.gcfy-attachment-status');
      chip.remove();
      if (!box || !box.querySelector('#footer') || !saved || !isGif(saved.gif) || attachments.has(box)) continue;
      hsTrace('attach:adopted_chip', { gifId: saved.gif.id });
      attachTo(box, saved.gif, {
        greyed: Array.isArray(saved.greyed) ? saved.greyed.filter(isStyle) : [],
        status: status ? status.textContent : '',
        kind: status ? status.dataset.kind : undefined,
      });
    }
  }

  function enableSubmit(box) {
    const submit = submitOf(box);
    const att = attachments.get(box);
    if (!submit || !att || att.posting || editorOf(box)?.textContent.trim()) return;
    if (submit.disabled) submit.disabled = false;
    if (submit.hasAttribute('aria-disabled')) submit.removeAttribute('aria-disabled');
    for (const style of BUTTON_STYLES) {
      if (!submit.classList.contains(style[0])) continue;
      submit.classList.replace(style[0], style[1]);
      if (!att.greyed.includes(style)) { att.greyed.push(style); saveChip(att); }
    }
  }

  function detach(box, restoreSubmit) {
    const att = attachments.get(box);
    if (!att) return;
    attachments.delete(box);
    att.observer.disconnect();
    att.chip.remove();
    const submit = submitOf(box);
    const editor = editorOf(box);
    if (restoreSubmit && submit && editor && !editor.textContent.trim()) {
      submit.disabled = true;
      for (const [disabled, enabled] of att.greyed) submit.classList.replace(enabled, disabled);
    }
  }

  function setChipStatus(att, text, kind) {
    att.status.textContent = text || '';
    if (kind) att.status.dataset.kind = kind;
    else delete att.status.dataset.kind;
  }

  async function post(box) {
    const att = attachments.get(box);
    const editor = editorOf(box);
    const submit = submitOf(box);
    if (!att || att.posting || !editor || !submit) return;

    const nonce = newNonce();
    const marker = `[[gif:${att.gif.id}:${nonce}]]`;
    let settle;
    const settled = new Promise((resolve) => { settle = resolve; });
    let armedAck;
    const armedPromise = new Promise((resolve) => { armedAck = resolve; });
    let seen = false;

    hsTrace('post:start', {
      nonce,
      gifId: att.gif.id,
      initialRating: att.gif.contentRating || null,
      submitDisabled: Boolean(submit.disabled),
    });

    fromMain.set(nonce, (msg) => {
      if (msg.type === 'armed') armedAck(true);
      else if (msg.type === 'refused') armedAck('refused');
      else if (msg.type === 'seen') {
        seen = true;
        hsTrace('post:seen_by_main', { nonce });
      } else if (msg.type === 'retrying') {
        hsTrace('post:retrying', { nonce, attempt: msg.attempt, tries: msg.tries });
        setChipStatus(att, `YouTube turned it down. Trying again (${msg.attempt} of ${msg.tries})…`);
      } else if (msg.type === 'result') {
        hsTrace('post:result_from_main', { nonce, ok: Boolean(msg.ok), error: msg.error || null });
        settle(msg);
      }
    });

    att.posting = true;
    att.chip.toggleAttribute('data-busy', true);
    setChipStatus(att, 'Posting…');
    try {
      let rating = att.gif.contentRating;
      if (rating !== 'G') {
        setChipStatus(att, 'Checking the GIF…');
        hsTrace('post:check_start', { nonce, gifId: att.gif.id });
        const checked = await Promise.race([
          chrome.runtime.sendMessage({ type: 'check', id: att.gif.id }).catch(() => null),
          sleep(CHECK_TIMEOUT_MS).then(() => null),
        ]);
        const found = checked && checked.ok && Array.isArray(checked.gifs) && checked.gifs.find((g) => g.id === att.gif.id);
        rating = found ? found.contentRating : null;
        hsTrace('post:check_done', { nonce, checkedOk: Boolean(checked && checked.ok), rating });
        if (rating && rating !== 'G') {
          setChipStatus(att, `YouTube only takes GIFs that Tenor rates G. This one is rated ${rating}. Nothing was posted.`, 'error');
          return;
        }
        if (!box.isConnected || !editor.getClientRects().length) {
          hsTrace('post:aborted_box_closed_after_check', { nonce });
          setChipStatus(att, 'The comment box was closed. Open it and try again.', 'error');
          return;
        }
        setChipStatus(att, 'Posting…');
      }

      toMain({ type: 'arm', id: att.gif.id, ratedG: rating === 'G', nonce });
      const armed = await Promise.race([armedPromise, sleep(ARM_TIMEOUT_MS).then(() => false)]);
      hsTrace('post:armed_wait_done', { nonce, armed });

      if (armed !== true) {
        setChipStatus(att, armed === 'refused'
          ? 'Not ready in this tab yet. Try again in a few seconds, or refresh this page.'
          : 'The page hook is not running. Refresh this page and try again.', 'error');
        return;
      }
      if (!box.isConnected || !editor.getClientRects().length) {
        hsTrace('post:disarm_box_closed', { nonce });
        toMain({ type: 'disarm', nonce });
        setChipStatus(att, 'The comment box was closed. Open it and try again.', 'error');
        return;
      }

      appendMarker(editor, marker);
      for (let i = 0; i < 20 && submit.disabled; i++) await sleep(50);
      hsTrace('post:before_submit_click', {
        nonce,
        marker,
        submitDisabled: Boolean(submit.disabled),
        editorText: editor.textContent,
      });
      passThrough = true;
      try { submit.click(); } finally { passThrough = false; }
      hsTrace('post:after_submit_click', { nonce });

      let result = await Promise.race([settled, sleep(SUBMIT_GRACE_MS).then(() => null)]);
      if (!result && seen) {
        hsTrace('post:waiting_extended_result', { nonce, timeoutMs: RESULT_TIMEOUT_MS });
        result = await Promise.race([settled, sleep(RESULT_TIMEOUT_MS).then(() => null)]);
      }
      hsTrace('post:settled', { nonce, seen, result });

      if (result && result.ok) {
        detach(box, false);
        return;
      }
      toMain({ type: 'disarm', nonce });
      if (editor.isConnected) removeMarker(editor, marker);
      setChipStatus(att, (result && result.error) || 'The GIF was not sent. Nothing was posted.', 'error');
    } finally {
      fromMain.delete(nonce);
      att.posting = false;
      att.chip.toggleAttribute('data-busy', false);
      if (retired) {
        release(box);
        document.dispatchEvent(new CustomEvent(RELEASED));
      } else {
        enableSubmit(box);
      }
    }
  }

  const boxIn = (path) => path.find((n) => n.localName === 'ytd-commentbox');

  window.addEventListener('click', (e) => {
    if (passThrough) return;
    const path = e.composedPath();
    const box = boxIn(path);
    if (!box || !attachments.has(box)) return;
    const submit = box.querySelector('#submit-button');
    if (submit && path.includes(submit)) {
      hsTrace('capture_click:intercept_submit', {
        gifId: attachments.get(box)?.gif?.id,
        alreadyPosting: Boolean(attachments.get(box)?.posting),
        editorText: editorOf(box)?.textContent,
      });
      e.preventDefault();
      e.stopPropagation();
      post(box);
    }
  }, { capture: true, signal });
})();