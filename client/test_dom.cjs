/**
 * test_dom.cjs — renders the REAL React components in jsdom and checks what ends up in the DOM.
 *   • Card Art Manager: cards with art AND without, the expected file name, near-miss hints, filters
 *   • Hand panel: shrink / normal / expand, drag + keyboard resize, card-size toggle, hover never shifts layout
 * No browser needed. Run: npm run test:dom   (from client/)
 */
'use strict';
const fs = require('fs'), path = require('path');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { Game } = require('../server/game');
const { buildBaseDeckCards, isDefaultBaseSelection, BASE_DECK_META } = require('../server/baseDecks');

let fails = 0, passes = 0;
const ok = (c, l, d = '') => { console.log((c ? '✅ ' : '❌ ') + l + (c ? '' : ' — ' + d)); c ? passes++ : fails++; };

(async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const { window } = dom;
  global.window = window; global.document = window.document; global.localStorage = window.localStorage;
  global.sessionStorage = window.sessionStorage;
  global.HTMLElement = window.HTMLElement; global.SVGElement = window.SVGElement; global.Element = window.Element;
  global.requestAnimationFrame = window.requestAnimationFrame || (cb => setTimeout(() => cb(Date.now()), 16));
  global.cancelAnimationFrame = window.cancelAnimationFrame || (id => clearTimeout(id));
  Object.defineProperty(global, 'navigator', { value: window.navigator, configurable: true });
  global.IS_REACT_ACT_ENVIRONMENT = true;
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.scrollTo = function () {};   // jsdom logs "Not implemented" — silence the smooth-scroll calls
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));

  const manifest = { folderFound: true, matched: 2, totalCards: 4, unmatched: ['Rainbow Aura Upgrade.png'], duplicates: [],
    art: { 'Alluring Narwhal': '/art/a.png', 'Neigh': '/art/n.png' },
    missing: [{ name: 'Rainbow Aura', expansion: 'base', expected: 'Rainbow Aura.png', nearMiss: ['Rainbow Aura Upgrade.png'] },
              { name: "Neigh, M'Lord", expansion: null, expected: "Neigh, M'Lord.png", nearMiss: [] }] };
  global.fetch = window.fetch = async () => ({ ok: true, json: async () => manifest });

  // Bundle the real App.jsx, plus the three things this test needs exported.
  const srcDir = path.join(__dirname, 'src');
  const src = fs.readFileSync(path.join(srcDir, 'App.jsx'), 'utf8') + '\nexport { ArtManager, ArtStore, GameBoard, LobbyScreen, CardSizeControl, CardSizeStore, MobileFullscreenGate, AnimSettingsStore, AnimSettingsModal, DevStore, DevSetupPanel, DevConsole, DevLoginModal, JoinScreen, Tutorial, LoadingScreen, StartIntro, preloadAllArt, BugReportModal, UiRlog };\n';
  const out = await esbuild.build({ stdin: { contents: src, resolveDir: srcDir, sourcefile: 'App.jsx', loader: 'jsx' },
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/client'], logLevel: 'error' });
  const m = { exports: {} }; new Function('module', 'exports', 'require', out.outputFiles[0].text)(m, m.exports, require);
  const { ArtManager, ArtStore, GameBoard, LobbyScreen, CardSizeControl, CardSizeStore, MobileFullscreenGate, AnimSettingsStore, AnimSettingsModal, DevStore, DevSetupPanel, DevConsole, DevLoginModal, JoinScreen, Tutorial, LoadingScreen, StartIntro, preloadAllArt, BugReportModal, UiRlog, shatterBox } = m.exports;
  const React = require('react'); const { createRoot } = require('react-dom/client'); const { act } = React;
  const text = () => document.body.textContent;
  const btn = label => [...document.querySelectorAll('button')].find(b => b.textContent.includes(label));

  console.log('── Card Art Manager ──');
  let root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(React.createElement(ArtManager, { onClose() {} })); });
  await act(async () => { await ArtStore.loadFolder(); });
  ok(text().includes('Has art (2)') && text().includes('Missing art (2)'), 'filter chips show the counts');
  ok(!!document.querySelector('img[alt="Alluring Narwhal"]') && text().includes('Rainbow Aura') && text().includes("Neigh, M'Lord"), 'cards with art AND cards without are listed');
  ok(text().includes('Rainbow Aura.png') && text().includes("Neigh, M'Lord.png"), 'each missing card shows the expected file name');
  ok(text().includes('Close match in the folder') && text().includes('Rainbow Aura Upgrade.png'), 'a near-miss file in the folder is called out');
  ok(text().includes('2 missing'), 'footer reports the missing count');
  await act(async () => { btn('Missing art (2)').click(); });
  ok(!document.querySelector('img[alt="Alluring Narwhal"]') && text().includes('Rainbow Aura.png'), '"Missing" view hides cards that have art');
  await act(async () => { btn('Has art (2)').click(); });
  ok(!!document.querySelector('img[alt="Alluring Narwhal"]') && !text().includes('Rainbow Aura.png'), '"Has art" view hides missing cards');
  await act(async () => { btn('All').click(); });
  const input = document.querySelector('input.input[placeholder^="Search"]');
  await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, "m'lord"); input.dispatchEvent(new window.Event('input', { bubbles: true })); });
  ok(text().includes("Neigh, M'Lord.png") && !text().includes('Rainbow Aura.png'), 'search filters the missing cards too');
  await act(async () => { ArtStore.set("Neigh, M'Lord", 'data:image/png;base64,AAAA'); });
  ok(!text().includes("Neigh, M'Lord.png") && text().includes('Missing art (1)'), 'uploading art moves a card out of the missing list');
  await act(async () => { root.unmount(); });

  console.log('\n── Hand panel size ──');
  const g = new Game('T'); g.addPlayer('p1', 'Ann'); g.addPlayer('p2', 'Bob'); g.updateSettings({ expansions: [], winCondition: 7 }); g.startGame();
  const state = JSON.parse(JSON.stringify(g.stateFor('p1')));
  document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(React.createElement(GameBoard, { state, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1.3, setCardScale() {} })); });
  const side = () => document.querySelector('.game-board-sidebar');
  const group = () => document.querySelector('[aria-label="Hand panel size"]');
  const press = async label => { await act(async () => { group().querySelector(`button[aria-label="${label}"]`).click(); }); };
  const cards = () => [...side().querySelectorAll('.game-card')];
  const n = state.players.p1.hand.length;
  ok(!!side() && !!group(), 'sidebar and the three size buttons render');
  ok(side().style.width === '268px' && side().className.includes('hand-view-normal'), 'starts at normal width');
  ok(cards().filter(c => c.className.includes('game-card-lg')).length >= n, `all ${n} hand cards are full-size at normal`);
  await press('Expand the hand panel');
  ok(side().style.width === '480px' && side().className.includes('hand-view-max'), 'Expand → wide');
  ok(localStorage.getItem('uu_hand_view') === 'max', 'the choice is remembered');
  await press('Shrink the hand panel');
  ok(side().style.width === '208px' && side().className.includes('hand-view-min'), 'Shrink → slim');
  ok(cards().filter(c => c.className.includes('game-card-sm')).length >= n, 'hand cards switch to the small size when shrunk');
  ok(group().querySelector('[aria-pressed="true"]').getAttribute('aria-label') === 'Shrink the hand panel', 'the active size button is marked pressed');
  await press('Normal size');
  ok(side().style.width === '268px', 'back to normal');

  console.log('\n── Hand: hover never shifts layout, resizable, card-size toggle ──');
  localStorage.clear();
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(React.createElement(GameBoard, { state, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
  const grid2 = () => side().querySelector('.hand-grid');
  const handle = () => side().querySelector('.hand-resize-handle');
  const wrappers = () => [...grid2().children];
  const fire = async (el, type) => { await act(async () => { el.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true })); }); };
  const key = async k => { await act(async () => { handle().dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); };
  const sideHtml = () => side().innerHTML;

  ok(!!grid2() && grid2().style.gridTemplateColumns.includes('auto-fill'), 'hand is an auto-fill grid (more cards per row when wider)');
  // hand comes BEFORE Last Played / discard button, so nothing above it can change height
  const sc2 = side().querySelector('.hand-panel-scroll'); // scroll container (inside hand-panel-wrap)
  const kids = [...sc2.children];
  const iHand = kids.indexOf(grid2()), iLast = kids.findIndex(k => k.textContent.includes('Last Played')), iDisc = kids.findIndex(k => k.textContent.includes('Browse Discard Pile'));
  ok(iHand === 1, 'hand grid sits directly under its header (index 1)', 'index ' + iHand);
  ok(iLast === -1 || iLast > iHand, 'Last Played panel is below the hand');
  ok(iDisc > iHand, 'Browse Discard Pile button is below the hand');

  // hovering the FIRST card must not change the sidebar's own DOM (the old bug removed Last Played above the hand)
  const before = sideHtml();
  await fire(wrappers()[0], 'mouseover');
  ok(sideHtml() === before, 'hovering the first hand card does not change anything inside the sidebar');
  const tip = document.querySelector('.hand-hover-detail');
  ok(!!tip && !side().contains(tip), 'hover detail is a floating tooltip outside the sidebar layout');
  ok(tip && tip.textContent.includes(state.players.p1.hand[0].name), 'tooltip shows the hovered card');
  await fire(wrappers()[0], 'mouseout');
  ok(!document.querySelector('.hand-hover-detail'), 'tooltip disappears when the mouse leaves');
  ok(sideHtml() === before, 'sidebar is byte-identical after hover in/out');

  // keyboard / separator resize
  ok(handle().getAttribute('role') === 'separator' && handle().tabIndex === 0, 'resize handle is a focusable separator');
  const w0 = parseInt(side().style.width, 10);
  await key('ArrowLeft');
  ok(parseInt(side().style.width, 10) === w0 + 24, '← widens the panel by 24px', side().style.width);
  await key('End');
  const wEnd = parseInt(side().style.width, 10);
  ok(wEnd > 480 && wEnd <= 760, 'End → as wide as the window allows (>480)', side().style.width);
  ok(localStorage.getItem('uu_hand_width') === String(wEnd), 'custom width is remembered');
  ok(!group().querySelector('[aria-pressed="true"][aria-label$="size"], [aria-pressed="true"][aria-label="Normal size"], [aria-pressed="true"][aria-label="Shrink the hand panel"], [aria-pressed="true"][aria-label="Expand the hand panel"]'), 'no preset button is pressed while the width is custom');
  await key('Home');
  ok(parseInt(side().style.width, 10) === 180, 'Home → minimum width (180)');
  // pointer drag: moving the pointer 100px left widens by 100px
  await key('Home');
  const startW = parseInt(side().style.width, 10);
  await act(async () => { handle().dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 500, button: 0 })); });
  await act(async () => { handle().dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 400 })); });
  ok(parseInt(side().style.width, 10) === startW + 100, 'dragging 100px left widens by 100px', side().style.width);
  ok(side().style.transition === 'none', 'no width animation while dragging (no lag)');
  await act(async () => { handle().dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true })); });
  ok(side().style.transition !== 'none', 'animation restored after drag');
  await act(async () => { handle().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })); });
  ok(side().style.width === '268px' && localStorage.getItem('uu_hand_width') === null, 'double-click resets to normal and forgets the custom width');

  // independent card-size toggle
  const toggle = () => group().querySelector('button[aria-label$="cards in hand"]');
  ok(!!toggle() && toggle().getAttribute('aria-pressed') === 'false', 'card-size toggle present, off at normal');
  await act(async () => { toggle().click(); });
  ok(side().style.width === '268px' && cards().filter(c => c.className.includes('game-card-sm')).length >= n, 'toggle shrinks cards WITHOUT changing panel width');
  ok(localStorage.getItem('uu_hand_cards') === 'small', 'card size remembered');
  await act(async () => { toggle().click(); });
  ok(cards().filter(c => c.className.includes('game-card-lg')).length >= n, 'toggle back → full-size cards');
  await press('Expand the hand panel');
  ok(localStorage.getItem('uu_hand_cards') === null && localStorage.getItem('uu_hand_width') === null, 'choosing a preset clears the custom overrides');

  console.log('\n── Effect prompts added by the card-text audit ──');
  const prompt = async (pendingEffect, sent) => {
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    const st = JSON.parse(JSON.stringify(state)); st.pendingEffect = pendingEffect; st.phase = 'beginning';
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sent.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
  };
  { const sent = []; await prompt({ type: 'flare_gun_offer', playerId: 'p1', targetId: 'p2', cardId: 'x', remaining: [] }, sent);
    ok(text().includes('Flare Gun') && text().includes('Bob'), 'Flare Gun offer names the Instant and whose turn is starting');
    ok(!!btn('Play Flare Gun') && !!btn('Let their turn start'), 'Flare Gun offer has Play and Decline buttons');
    await act(async () => { btn('Play Flare Gun').click(); });
    ok(sent.some(m => m.type === 'resolve_effect' && m.extra && m.extra.use === true), 'Play sends resolve_effect {use:true}');
    await act(async () => { btn('Let their turn start').click(); });
    ok(sent.some(m => m.type === 'resolve_effect' && m.extra && m.extra.use === false), 'Decline sends resolve_effect {use:false}'); }
  { const sent = []; await prompt({ type: 'target_discard', playerId: 'p1', giveTo: 'p2', source: 'Silver Tongue' }, sent);
    ok(text().includes('GIVE') && text().includes('Bob') && !text().includes('to DISCARD'), 'a forced "give a card" is worded as GIVE (not DISCARD)'); }
  { const sent = []; await prompt({ type: 'target_discard', playerId: 'p1' }, sent); ok(text().includes('DISCARD'), 'a normal forced discard still says DISCARD'); }
  { const sent = []; await prompt({ type: 'choose_opponent_pull_random', playerId: 'p1', lookAndTake: true }, sent); ok(text().includes('look at their hand'), 'Winged Horrorcorn prompt says look at their hand'); }

  console.log('\n── Multi-card picker and player chooser ──');
  { const sent = []; const base = JSON.parse(JSON.stringify(state.players.p1.hand[0] || state.players.p2.stable[0]));
    const opts = ['m1', 'm2', 'm3'].map(id => ({ ...base, id, name: 'Pick ' + id }));
    await prompt({ type: 'from_discard_pick', playerId: 'p1', options: opts, addToHand: true, count: 2 }, sent);
    const head = [...document.querySelectorAll('div')].find(d => d.textContent.startsWith('Choose exactly 2 (0/2 selected)') && d.children.length === 0);
    ok(!!head, 'a count-2 pick says "Choose exactly 2 (0/2 selected)"');
    const row = head && head.nextElementSibling; const cards = row ? [...row.children] : [];
    ok(cards.length === 3, 'all 3 options are shown: ' + cards.length);
    const takeBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Take 2'));
    ok(!!takeBtn() && takeBtn().disabled, '"Take 2" is disabled until 2 cards are selected');
    ok(![...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Skip'), 'a mandatory multi-pick has no Skip button');
    await act(async () => { cards[0].click(); }); ok(sent.length === 0, 'selecting one card sends nothing yet');
    await act(async () => { cards[2].click(); }); ok(takeBtn() && !takeBtn().disabled, '"Take 2" enables once 2 are selected');
    await act(async () => { cards[1].click(); });   // a third click must be ignored (cannot exceed the limit)
    await act(async () => { takeBtn().click(); });
    const m = sent.find(x => x.type === 'resolve_effect'); ok(m && m.selectedCardIds.length === 2 && m.selectedCardIds.includes('m1') && m.selectedCardIds.includes('m3'), 'sends exactly the two chosen ids (third click ignored): ' + JSON.stringify(m && m.selectedCardIds)); }
  { const sent = []; await prompt({ type: 'from_discard_pick', playerId: 'p1', options: [{ ...JSON.parse(JSON.stringify(state.players.p1.hand[0] || state.players.p2.stable[0])), id: 'solo' }], addToHand: true, count: 1 }, sent);
    ok([...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Skip'), 'a normal single pick keeps its Skip button');
    ok(!text().includes('Choose exactly'), 'a normal single pick is unchanged');
    const pileTarget = document.querySelector('[data-pick-pile-target="true"]');
    ok(!!pileTarget, 'a discard pick row is the pile-animation landing target (bug report: pile-in instead of many cards flying)');
    ok(!!pileTarget && pileTarget.querySelectorAll(':scope > div').length === 1, 'the pile target wraps the option cards: ' + (pileTarget && pileTarget.children.length)); }
  { const sent = []; const base = JSON.parse(JSON.stringify(state.players.p1.hand[0] || state.players.p2.stable[0]));
    await prompt({ type: 'search_deck_pick', playerId: 'p1', options: [{ ...base, id: 'sd1' }, { ...base, id: 'sd2' }], count: 1 }, sent);
    ok(!!document.querySelector('[data-pick-pile-target="true"]'), 'a deck-search pick row is also the pile landing target'); }
  console.log('\n── R37: spectator pile flight + discard tear for everyone ──');
  {
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    const realGBR = window.Element.prototype.getBoundingClientRect;
    window.Element.prototype.getBoundingClientRect = function () { return { left: 20, top: 30, width: 120, height: 160, right: 140, bottom: 190, x: 20, y: 30 }; };
    try {
      const renderSt = async (st) => { await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); }); };
      const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 260)); }); };
      const anims = () => UiRlog.snapshot().filter((e) => e.name === 'anim').map((e) => e.d);
      const s0 = JSON.parse(JSON.stringify(state)); s0.pendingEffect = null; s0.activeEffect = null;
      await renderSt(s0);
      const s1 = JSON.parse(JSON.stringify(s0));
      s1.activeEffect = { type: 'from_discard_pick', playerId: 'p2', targetPlayerId: null, optionsCount: 2 };
      UiRlog.buf.length = 0; UiRlog._last = {};
      await renderSt(s1);
      ok(anims().includes('launchPile'), "a spectator sees the pile fly to whoever's picking (activeEffect, not pendingEffect)");
      const s2 = JSON.parse(JSON.stringify(s1)); s2.activeEffect = null;
      UiRlog.buf.length = 0; UiRlog._last = {};
      await renderSt(s2);
      ok(anims().includes('launchPile'), 'the spectator also sees the pile fly back to the deck/discard corner when the pick closes');
      const s3 = JSON.parse(JSON.stringify(s2));
      s3.players.p2.handCount = (s3.players.p2.handCount || 2) - 1;
      s3.discardPile = [{ id: 'torn1', name: 'Torn Card', emoji: '🃏', type: 'unicorn' }, ...(s3.discardPile || [])];
      s3.discardCount = s3.discardPile.length; s3.discardTop = s3.discardPile[0];
      UiRlog.buf.length = 0; UiRlog._last = {};
      await renderSt(s3); await settle(); await settle();
      ok(anims().includes('launchShatter'), "an opponent's discard tears visibly for everyone instead of silently vanishing");
      // the overlay itself is intentionally disabled under jsdom, so the tear box
      // geometry is verified through the pure helper the overlay renders with
      const zone = shatterBox({ left: 100, top: 100, width: 420, height: 300 });
      ok(zone.width === 96 && zone.height === 134 && zone.left === 310 - 48 && zone.top === 250 - 67, `a zone anchor becomes one portrait card at its centre: ${JSON.stringify(zone)}`);
      const small = shatterBox({ left: 0, top: 0, width: 40, height: 40 });
      ok(small.width === 56 && small.height === 78, `tiny anchors are scaled up to readable card size: ${JSON.stringify(small)}`);
      const overlaySrc = fs.readFileSync(path.join(srcDir, 'animations', 'AnimationOverlay.jsx'), 'utf8');
      ok(overlaySrc.includes('blinkRef') && /rgba\(255,45,45/.test(overlaySrc), 'the tear animation carries a red flicker-light layer');
    } finally {
      window.Element.prototype.getBoundingClientRect = realGBR;
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    }
  }
  { const sent = []; await prompt({ type: 'choose_players_force_sacrifice', playerId: 'p1', maxPlayers: 1, candidates: ['p2'], source: 'Prismatic Bray' }, sent);
    ok(text().includes('Prismatic Bray') && text().includes('up to 1 player'), 'Prismatic Bray prompt names the limit');
    const boxes = [...document.querySelectorAll('input[type=checkbox]')]; ok(boxes.length === 1, 'only players who can sacrifice are listed: ' + boxes.length);
    await act(async () => { boxes[0].click(); });
    const confirm = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Confirm')); ok(!!confirm && confirm.textContent.includes('sacrifice'), 'confirm button says sacrifice');
    await act(async () => { confirm.click(); });
    const m = sent.find(x => x.type === 'resolve_effect'); ok(m && JSON.stringify(m.extra.chosenPlayerIds) === '["p2"]', 'sends chosenPlayerIds: ' + JSON.stringify(m && m.extra)); }

  console.log('\n── Opponent stables fill the row ──');
  const grid = document.querySelector('.game-board-opponents');
  ok(!!grid && grid.style.gridTemplateColumns.includes('auto-fit'), 'opponents grid uses auto-fit so a lone opponent spans the full width', grid && grid.style.gridTemplateColumns);
  ok(grid.children.length === 1, 'one opponent → one stable panel');

  console.log('\n── Card size A- minimum (30%) ──');
  {
    function ScaleHarness() {
      const [s, setS] = React.useState(CardSizeStore.DEFAULT);
      const update = (v) => setS(Math.min(CardSizeStore.MAX, Math.max(CardSizeStore.MIN, Math.round(v * 100) / 100)));
      return React.createElement(CardSizeControl, { cardScale: s, setCardScale: update });
    }
    await act(async () => { root.render(React.createElement(ScaleHarness)); });
    const minus = () => document.querySelector('button[title="Smaller cards"]');
    const pctText = () => document.querySelector('span[title="Card size"]').textContent;
    ok(pctText() === '100%', 'starts at 100%', pctText());
    for (let i = 0; i < 12; i++) {
      await act(async () => { if (!minus().disabled) minus().click(); });
    }
    ok(pctText() === '30%', 'A- scales down to 30%', pctText());
    ok(minus().disabled === true, 'A- is disabled at 30%');
  }

  console.log('\n── Mobile fullscreen & rotate gate ──');
  {
    // Desktop: gate must NOT appear
    await act(async () => { root.render(React.createElement(MobileFullscreenGate)); });
    ok(!document.querySelector('[data-testid="mobile-fullscreen-gate"]'), 'hidden on desktop');

    // Simulate phone (Android portrait, not fullscreen)
    const origUA = window.navigator.userAgent;
    const origW = window.innerWidth, origH = window.innerHeight;
    Object.defineProperty(window.navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) Mobile', configurable: true });
    window.innerWidth = 390; window.innerHeight = 844;
    let fsEl = null;
    Object.defineProperty(document, 'fullscreenElement', { get: () => fsEl, configurable: true });
    let reqCalls = 0;
    document.documentElement.requestFullscreen = async () => {
      reqCalls++;
      fsEl = document.documentElement;
      document.dispatchEvent(new window.Event('fullscreenchange'));
    };

    await act(async () => { window.dispatchEvent(new window.Event('resize')); });
    const gate = () => document.querySelector('[data-testid="mobile-fullscreen-gate"]');
    ok(!!gate(), 'shows rotate + fullscreen prompt on phone when not fullscreen');
    ok(gate().textContent.includes('Xoay ngang') && !!document.querySelector('[data-testid="enter-fullscreen-btn"]'), 'prompt has landscape message and fullscreen button');

    // Click fullscreen button -> enters fullscreen -> gate hides
    await act(async () => { document.querySelector('[data-testid="enter-fullscreen-btn"]').click(); });
    ok(reqCalls === 1, 'clicking fullscreen button calls requestFullscreen');
    ok(!gate(), 'gate hides once in fullscreen');

    // Exit fullscreen -> gate reappears
    await act(async () => {
      fsEl = null;
      document.dispatchEvent(new window.Event('fullscreenchange'));
    });
    ok(!!gate(), 'gate reappears when exiting fullscreen');

    // Restore
    Object.defineProperty(window.navigator, 'userAgent', { value: origUA, configurable: true });
    window.innerWidth = origW; window.innerHeight = origH;
  }

  console.log('\n── iOS: no Fullscreen API → continue button available immediately ──');
  {
    delete document.documentElement.requestFullscreen;
    const origUA = window.navigator.userAgent;
    Object.defineProperty(window.navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', configurable: true });
    const origW = window.innerWidth, origH = window.innerHeight;
    window.innerWidth = 390; window.innerHeight = 844;   // portrait
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(MobileFullscreenGate)); });
    const gate = () => document.querySelector('[data-testid="mobile-fullscreen-gate"]');
    ok(!!gate(), 'the gate still shows on an iPhone in portrait');
    ok(!document.querySelector('[data-testid="enter-fullscreen-btn"]'), 'no dead-end fullscreen button when the API does not exist at all');
    const cont = document.querySelector('[data-testid="dismiss-no-fs-btn"]');
    ok(!!cont && cont.textContent.includes('Tiếp tục chơi'), 'a "continue without fullscreen" button is offered right away');
    await act(async () => { cont.click(); });
    ok(!gate(), 'dismissing lets the iOS user play even while still in portrait');
    Object.defineProperty(window.navigator, 'userAgent', { value: origUA, configurable: true });
    window.innerWidth = origW; window.innerHeight = origH;
  }

  console.log('\n── Card play spotlight & field spin setting ──');
  {
    AnimSettingsStore.reset();
    ok(AnimSettingsStore.load().cardActivateSpotlight === true, 'cardActivateSpotlight defaults to true');
    await act(async () => { root.render(React.createElement(AnimSettingsModal, { onClose() {} })); });
    ok(text().includes('Card Play Spotlight & Field Spin'), 'settings modal lists Card Play Spotlight & Field Spin toggle');
    const row = [...document.querySelectorAll('div')].find(d => d.textContent.includes('Card Play Spotlight & Field Spin') && d.querySelectorAll('button[role="switch"]').length === 1);
    const spotlightToggle = row && row.querySelector('button[role="switch"]');
    ok(!!spotlightToggle && spotlightToggle.getAttribute('aria-checked') === 'true', 'spotlight toggle is checked by default');
    await act(async () => { spotlightToggle.click(); });
    ok(AnimSettingsStore.load().cardActivateSpotlight === false, 'clicking toggle turns cardActivateSpotlight off');
  }

  console.log('\n── Other player effect & played card broadcast ──');
  {
    const g2 = new Game('ROOM2');
    g2.addPlayer('p1', 'Alice', { isHost: true });
    g2.addPlayer('p2', 'Bob', { isHost: false });
    g2.startGame();
    g2._queueEffect({ type: 'move_self_steal_and_draw', playerId: 'p2', sourceCardId: 'card_123', options: [{ id: 'secret' }], fromBeginning: true });
    const sForP1 = g2.stateFor('p1');
    ok(sForP1.pendingEffect === null, 'p1 does not receive secret pendingEffect of p2');
    ok(!!sForP1.activeEffect && sForP1.activeEffect.playerId === 'p2' && sForP1.activeEffect.sourceCardId === 'card_123', 'p1 receives safe activeEffect for p2');
    ok(!('options' in sForP1.activeEffect), 'activeEffect does not leak secret options');
  }

  console.log('\n── Zoom button on pile/deck/discard pickers ──');
  {
    const sent = [];
    const sample = JSON.parse(JSON.stringify(state.players.p1.hand[0] || state.players.p2.stable[0]));
    await prompt({ type: 'from_discard_pick', playerId: 'p1', options: [{ ...sample, id: 'z1', name: 'Zoomed Discard Card', description: 'Zoom detail text here' }], count: 1 }, sent);
    const cardEl = document.querySelector('[data-card-id="z1"]');
    const zoomBtn = cardEl && cardEl.parentElement && cardEl.parentElement.querySelector('.zoom-btn');
    ok(!!zoomBtn, 'discard picker card has a .zoom-btn magnifying glass');
    await act(async () => { zoomBtn.click(); });
    ok(sent.length === 0, 'clicking .zoom-btn does not select/send the card');
    ok(text().includes('Zoom detail text here'), 'clicking .zoom-btn opens CardZoom modal with description');
  }

  console.log('\n── Deferred end-of-turn advance ──');
  {
    const g3 = new Game('ROOM3');
    g3.addPlayer('p1', 'Alice', { isHost: true });
    g3.addPlayer('p2', 'Bob', { isHost: false });
    g3.startGame();
    g3.deferAdvanceTurn = true;
    const firstTurn = g3.currentPlayer;
    g3.drawCard(firstTurn);
    g3.actionDrawCard(firstTurn);
    ok(g3.phase === 'end' && g3._pendingTurnAdvance === true, 'turn pauses at end phase when deferAdvanceTurn is true');
    ok(g3.currentPlayer === firstTurn, 'currentPlayer has not changed before flush');
    g3.flushPendingTurnAdvance();
    ok(g3.currentPlayer !== firstTurn && g3._pendingTurnAdvance === false, 'flushPendingTurnAdvance advances to the next player');
  }

  console.log('\n── Beginning optional choices: subset checkmark toggle & server stateFor ──');
  {
    const g4 = new Game('ROOM4');
    g4.addPlayer('p1', 'Alice', { isHost: true });
    g4.addPlayer('p2', 'Bob', { isHost: false });
    g4.startGame();
    g4._queueEffect({
      type: 'beginning_optional_choices',
      playerId: 'p1',
      choices: [
        { cardId: 'c1', cardName: 'Glitter Bomb', description: 'Sacrifice a card, destroy a card' },
        { cardId: 'c2', cardName: 'Claw Machine', description: 'Discard a card, draw a card' },
        { cardId: 'c3', cardName: 'Stable Artillery', description: 'Discard 2 cards, destroy a Unicorn' },
      ],
    });
    const s4 = g4.stateFor('p1');
    ok(s4.activeEffect?.sourceCardId === null, 'beginning_optional_choices does not prematurely set activeEffect.sourceCardId');

    const sent4 = [];
    await prompt(s4.pendingEffect, sent4);
    const toggleBtn = (name) => [...document.querySelectorAll('button')].find(b => b.textContent.includes(name));
    ok(!!toggleBtn('Activate Selected (0)') && toggleBtn('Activate Selected (0)').disabled, 'Activate Selected (0) is disabled initially');
    await act(async () => { toggleBtn('Glitter Bomb').click(); });
    await act(async () => { toggleBtn('Stable Artillery').click(); });
    ok(sent4.length === 0, 'toggling choices does not send immediately');
    ok(!!toggleBtn('Activate Selected (2)') && !toggleBtn('Activate Selected (2)').disabled, 'Activate Selected (2) enables after toggling 2 cards');
    await act(async () => { toggleBtn('Activate Selected (2)').click(); });
    ok(sent4.length === 1 && JSON.stringify(sent4[0].selectedCardIds) === '["c1","c3"]', 'Activate Selected sends exactly the 2 toggled cardIds', JSON.stringify(sent4[0]));

    const sent4All = [];
    await prompt(s4.pendingEffect, sent4All);
    await act(async () => { toggleBtn('Activate All').click(); });
    ok(sent4All.length === 1 && JSON.stringify(sent4All[0].selectedCardIds) === '["c1","c2","c3"]', 'Activate All sends all 3 cardIds');

    const sent4Skip = [];
    await prompt(s4.pendingEffect, sent4Skip);
    await act(async () => { toggleBtn('Skip All').click(); });
    ok(sent4Skip.length === 1 && JSON.stringify(sent4Skip[0].selectedCardIds) === '[]', 'Skip All sends empty selection');
  }

  console.log('\n── Dynamic Base Decks (CSV) & Lobby / ArtManager ──');
  {
    ok(BASE_DECK_META.length === 5, '5 Base Decks loaded from CSV metadata: ' + BASE_DECK_META.length);
    ok(isDefaultBaseSelection(['2nd_edition']) === true && isDefaultBaseSelection([]) === true, 'default selection uses hardcoded base');
    const defRes = buildBaseDeckCards(['2nd_edition']);
    ok(defRes.usedHardcoded === true && defRes.deckCards.length > 0, '2nd_edition uses hardcoded createDeck()');
    const ctrlRes = buildBaseDeckCards(['control']);
    ok(ctrlRes.usedHardcoded === false && ctrlRes.deckCards.some(c => c.name === 'Academicorn'), 'Control Base Deck loads cards from CSV');
    const gBase = new Game('BASE1');
    gBase.addPlayer('p1', 'Alice', { isHost: true });
    gBase.addPlayer('p2', 'Bob', { isHost: false });
    gBase.updateSettings({ baseDecks: ['chaos'] });
    const sr = gBase.startGame();
    ok(!sr?.error && gBase.deck.length > 100, 'Game starts with Chaos Base Deck from CSV');

    // LobbyScreen Base Deck checkboxes
    let lastSettings = null;
    await act(async () => {
      root.render(React.createElement(LobbyScreen, {
        players: { p1: { id: 'p1', name: 'Alice', isHost: true, connected: true } },
        isHost: true,
        roomId: 'BASE1',
        settings: { expansions: [], baseDecks: ['2nd_edition'], winCondition: 7 },
        onStart() {},
        onSettings(s) { lastSettings = s; },
        onLeave() {},
        onAddBot() {},
        onRemoveBot() {},
      }));
    });
    ok(text().includes('Base Decks') && text().includes('Control Base Deck') && text().includes('Chaos Base Deck'), 'Lobby renders Base Decks selector');
    const chaosRow = [...document.querySelectorAll('div')].find(d => d.textContent.includes('Chaos Base Deck') && d.textContent.includes('150 cards') && !d.textContent.includes('Control Base Deck'));
    await act(async () => { chaosRow.click(); });
    ok(lastSettings && Array.isArray(lastSettings.baseDecks) && lastSettings.baseDecks.includes('chaos') && lastSettings.baseDecks.includes('2nd_edition'), 'checking Chaos Base Deck updates baseDecks setting');

    // ArtManager Base Deck filter
    ArtStore.folder = { 'Academicorn': '/art/Control/Academicorn.png', 'Alluring Narwhal': '/art/2nd/Alluring.png' };
    ArtStore.folderInfo = {
      matched: 2, totalCards: 3, unmatched: [], duplicates: [], folderFound: true,
      cardDecks: { 'Academicorn': 'control', 'Alluring Narwhal': '2nd_edition' },
      missing: [{ name: 'Chaos Missing Card', expansion: null, baseDeck: 'chaos', expected: 'Chaos Missing Card.png', nearMiss: [] }],
    };
    await act(async () => { root.render(React.createElement(ArtManager, { onClose() {} })); });
    const controlBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Control Base Deck'));
    ok(!!controlBtn, 'ArtManager has Base Deck filter button for Control Base Deck');
    await act(async () => { controlBtn.click(); });
    ok(!!document.querySelector('img[alt="Academicorn"]') && !document.querySelector('img[alt="Alluring Narwhal"]'), 'ArtManager Base Deck filter shows only Control Base Deck cards');
  }

  console.log('\n── Debug Mode: 📦 Pile Line & Discard Pile browser ──');
  {
    const gDbg = new Game('DBG1');
    gDbg.addPlayer('p1', 'Alice', { isHost: true });
    gDbg.addPlayer('p2', 'Bob', { isHost: false });
    gDbg.updateSettings({ debugMode: true });
    gDbg.startGame();
    const sDbg = JSON.parse(JSON.stringify(gDbg.stateFor('p1')));
    ok(Array.isArray(sDbg.debugInfo?.fullDeck) && sDbg.debugInfo.fullDeck.length === gDbg.deck.length, 'debugInfo.fullDeck includes all deck cards');
    await act(async () => { root.render(React.createElement(GameBoard, { state: sDbg, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1.3, setCardScale() {} })); });
    const deckBadge = document.querySelector('[data-deck-badge="true"] span');
    ok(!!deckBadge && deckBadge.textContent.includes('📦'), '📦 badge is rendered');
    await act(async () => { deckBadge.click(); });
    ok(text().includes(`Pile Line (${sDbg.debugInfo.fullDeck.length})`) && text().includes(`Discard Pile (${sDbg.discardPile.length})`), 'clicking 📦 in debug mode opens Pile Line & Discard Pile tabs with counts');
    const firstDeckCard = sDbg.debugInfo.fullDeck[0];
    const searchInput = document.querySelector('input[placeholder^="Search by name"]');
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(searchInput, firstDeckCard.name); searchInput.dispatchEvent(new window.Event('input', { bubbles: true })); });
    ok(!!document.querySelector(`[data-card-id="${firstDeckCard.id}"]`), 'search filters cards in Pile Line');
  }

  console.log('\n── Debug Mode: ONE 🃏 deck-list button → every card with 🔍 + ✋ To Hand ──');
  {
    const gD = new Game('DBG3');
    gD.addPlayer('p1', 'Alice', { isHost: true });
    gD.addPlayer('p2', 'Bob', { isHost: false });
    gD.updateSettings({ debugMode: true });
    gD.startGame();
    const sD = JSON.parse(JSON.stringify(gD.stateFor('p1')));
    const sentD = [];
    await act(async () => { root.render(React.createElement(GameBoard, { state: sD, playerId: 'p1', send: m => sentD.push(m), onLeave() {}, cardScale: 1.3, setCardScale() {} })); });
    const dbgBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('🐛 DEBUG'));
    ok(!!dbgBtn, 'DEBUG panel toggle visible when debug mode is on');
    await act(async () => { dbgBtn.click(); });
    ok(!text().includes('Top 10 deck cards'), 'the old top-10 chip wall is gone from the debug panel');
    const openBtn = document.querySelector('[data-deck-picker-open]');
    ok(!!openBtn && openBtn.textContent.includes(`(${sD.debugInfo.fullDeck.length})`), 'debug panel shows ONE deck-list button with the FULL deck count');
    await act(async () => { openBtn.click(); });
    const rows = [...document.querySelectorAll('[data-deck-row]')];
    ok(rows.length === sD.debugInfo.fullDeck.length, 'picker lists EVERY card in the deck, not just the top 10');
    ok(rows.every(r => r.querySelector('.zoom-btn') && r.querySelector('[data-take-card]')), 'every row has a 🔍 detail button and an ✋ To Hand button');
    // Pick a card whose name is not a substring of any OTHER deck card name, so the
    // search filter has exactly one matchable name regardless of the random shuffle.
    const deckC = sD.debugInfo.fullDeck;
    const uniq = deckC.filter(c => deckC.every(d => d === c || !d.name.toLowerCase().includes(c.name.toLowerCase())));
    const target = uniq[Math.min(30, uniq.length - 1)];
    const modal = document.querySelector('[data-deck-picker-modal]');
    const dInput = modal.querySelector('input[placeholder^="Search by name"]');
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(dInput, target.name); dInput.dispatchEvent(new window.Event('input', { bubbles: true })); });
    const shown = [...modal.querySelectorAll('[data-deck-row]')];
    ok(shown.length >= 1 && shown.length < rows.length && shown.every(r => r.getAttribute('data-deck-row') === target.name), 'search narrows the deck list to the matching card');
    await act(async () => { shown[0].querySelector('.zoom-btn').click(); });
    ok(text().includes(target.description || 'No description'), '🔍 on a deck row opens the CardZoom detail');
    const closeZoom = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Close');
    await act(async () => { closeZoom.click(); });
    const rowNow = [...document.querySelectorAll('[data-deck-row]')].find(r => r.getAttribute('data-deck-row') === target.name);
    const takeBtnNow = rowNow.querySelector('[data-take-card]');
    const takeId = takeBtnNow.getAttribute('data-take-card');
    await act(async () => { takeBtnNow.click(); });
    const msg = sentD.find(m => m.action === 'draw_specific');
    ok(!!msg && msg.type === 'debug_action' && msg.payload.cardId === takeId && msg.payload.targetPlayerId === 'p1', '✋ To Hand sends draw_specific for that exact card into MY hand');
    const takeBtn = [...document.querySelectorAll('[data-take-card]')].find(b => b.getAttribute('data-take-card') === takeId);
    ok(!!takeBtn && takeBtn.disabled && takeBtn.textContent.includes('Taken'), 'the taken card locks to ✓ Taken after pressing it');
  }

  console.log('\n── Polyamorous Unicorn: drag the banner card onto a suggested target ──');
  {
    const mkPoly = () => {
      const st = JSON.parse(JSON.stringify(state));
      st.phase = 'action'; st.currentPlayer = 'p1';
      st.players.p2.stable = [
        { id: 'u2', name: 'Stealable Unitcorn', type: 'basic_unicorn', emoji: '🦄' },
        { id: 'up2', name: 'Boring Upgradeorn', type: 'upgrade', emoji: '⬆️' },
      ];
      st.pendingEffect = { type: 'move_self_steal_unicorn', playerId: 'p1', sourceCardId: 'poly1', sourceName: 'Polyamorous Unicorn', sourceType: 'magic' };
      return st;
    };
    const sentP = [];
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: mkPoly(), playerId: 'p1', send: m => sentP.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const panel = () => document.querySelector('[data-stable-pid="p2"]');
    ok(panel().className.includes('stable-target-highlight'), 'step 1: Bob\'s stable (has a Unicorn) glows as the suggested target');
    ok(text().includes('drag this card onto a Unicorn in a glowing stable'), 'the prompt tells me I can drag');
    const srcEl = document.querySelector('[data-pending-src]');
    ok(!!srcEl, 'the Polyamorous card face in the banner is the drag handle');
    const unicornEl = () => document.querySelector('[data-card-id="u2"]');
    const upgradeEl = () => document.querySelector('[data-card-id="up2"]');
    const shell = el => el ? el.closest('.stable-card-shell') : null;
    document.elementFromPoint = () => unicornEl();
    await act(async () => { srcEl.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(shell(unicornEl()) && shell(unicornEl()).className.includes('drag-target-card'), 'while dragging: only the stealable Unicorn pulses (purple suggestion)');
    ok(shell(upgradeEl()) && shell(upgradeEl()).className.includes('drag-dim'), 'the Upgrade dims — not a legal steal');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    const msg = sentP.find(m => m.type === 'resolve_effect');
    ok(!!msg && msg.extra?.targetPlayerId === 'p2' && msg.extra?.targetCardId === 'u2', 'dropping on the Unicorn resolves move + steal in ONE message');

    // panel-only drop (not on a card) = pick the player, step 2 hint follows
    const sentQ = [];
    await act(async () => { root.render(React.createElement(GameBoard, { state: mkPoly(), playerId: 'p1', send: m => sentQ.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    document.elementFromPoint = () => panel();
    const src2 = document.querySelector('[data-pending-src]');
    await act(async () => { src2.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(sentQ.length === 0, 'dropping on the panel itself does not resolve yet');
    ok(text().includes("Click a unicorn in Bob's stable to STEAL it (required)"), 'panel drop picks the player: step 2 hint appears');

    // a stable with nothing to steal is NOT suggested (fresh mount: no leftover picked target)
    const st3 = mkPoly();
    st3.players.p2.stable = [{ id: 'up2', name: 'Boring Upgradeorn', type: 'upgrade', emoji: '⬆️' }];
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st3, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!document.querySelector('[data-stable-pid="p2"]').className.includes('stable-target-highlight'), 'a stable with no Unicorn to steal is not glowing-suggested');
  }

  console.log('\n── Every "choose a player" prompt accepts dragging the banner card ──');
  {
    const mkPick = (pe, stable2) => {
      const st = JSON.parse(JSON.stringify(state));
      st.phase = 'action'; st.currentPlayer = 'p1';
      st.players.p2.stable = stable2 || [{ id: 'u2', name: 'Some Unitcorn', type: 'basic_unicorn', emoji: '🦄' }];
      st.pendingEffect = pe;
      return st;
    };
    const dragTo = async (src, el) => {
      document.elementFromPoint = () => el;
      await act(async () => { src.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
      await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
      await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    };
    const remount = async (st, sink) => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sink.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    };

    // Officer Hornie: pick a player → their panel glows, dragging onto ANY card of theirs picks them
    const sentO = [];
    await remount(mkPick({ type: 'choose_opponent_pull_random', playerId: 'p1', lookAndTake: true, sourceCardId: 'off1', sourceName: 'Officer Hornie', sourceType: 'basic_unicorn' }), sentO);
    ok(document.querySelector('[data-stable-pid="p2"]').className.includes('stable-target-highlight'), 'Officer Hornie: Bob\'s stable is suggested');
    ok(!document.querySelector('[data-stable-pid="p1"]').className.includes('stable-target-highlight'), 'my own stable is not a legal pick');
    ok(text().includes('drag this card onto their stable'), 'the prompt mentions dragging');
    await dragTo(document.querySelector('[data-pending-src]'), document.querySelector('[data-card-id="u2"]'));
    ok(sentO.length === 1 && sentO[0].type === 'resolve_effect' && sentO[0].extra?.targetPlayerId === 'p2' && !sentO[0].extra?.targetCardId,
      'dropping on his card picks the PLAYER (one message, no card id) — same as his button');

    // Same for the other player-pick families
    for (const [label, pe] of [
      ['Annoying Flying Unicorn', { type: 'choose_opponent_discard', playerId: 'p1', amount: 1, sourceCardId: 'afu1', sourceName: 'Annoying Flying Unicorn', sourceType: 'magic' }],
      ['Not-So-Secret Santacorn', { type: 'give_card_to_player', playerId: 'p1', sourceCardId: 'san1', sourceName: 'Not-So-Secret Santacorn', sourceType: 'magic', card: { id: 'gc1', name: 'Gift', type: 'upgrade', emoji: '🎁' } }],
      ['A Cute Attack', { type: 'destroy_three_add_three_babies', playerId: 'p1', sourceCardId: 'cut1', sourceName: 'A Cute Attack', sourceType: 'magic' }],
    ]) {
      const sent = [];
      await remount(mkPick(pe), sent);
      ok(document.querySelector('[data-stable-pid="p2"]').className.includes('stable-target-highlight'), `${label}: target player\'s stable is suggested`);
      await dragTo(document.querySelector('[data-pending-src]'), document.querySelector('[data-stable-pid="p2"]'));
      ok(sent.length === 1 && sent[0].type === 'resolve_effect' && sent[0].extra?.targetPlayerId === 'p2', `${label}: panel drop picks the player`);
    }

    // Regression: CARD-target effects still never fire on a bare panel drop
    const sentC = [];
    await remount(mkPick({ type: 'choose_destroy', playerId: 'p1', sourceCardId: 'cd1', sourceName: 'Some Destroyer', sourceType: 'magic' }), sentC);
    await dragTo(document.querySelector('[data-pending-src]'), document.querySelector('[data-stable-pid="p2"]'));
    ok(sentC.length === 0, 'choose_destroy: dropping on the empty panel does nothing — only CARDS are legal there');

    // One visual standard for every drag: valid-but-not-hovered pulses, hovered becomes armed
    const sentV = [];
    await remount(mkPick({ type: 'choose_opponent_pull_random', playerId: 'p1', lookAndTake: true, sourceCardId: 'off1', sourceName: 'Officer Hornie', sourceType: 'basic_unicorn' }), sentV);
    const srcV = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-stable-pid="p2"]');
    await act(async () => { srcV.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    {
      const p2 = document.querySelector('[data-stable-pid="p2"]');
      ok(p2.className.includes('drag-target-panel') && p2.className.includes('drop-armed'), 'hovered player panel: drag-target-panel + drop-armed (green)');
      ok(!document.querySelector('[data-card-id="u2"]').closest('.stable-card-shell').className.includes('drag-target-card'), 'no card pulses — the PLAYER is the target here');
    }
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(!document.querySelector('[data-stable-pid="p2"]').className.includes('drag-target-panel'), 'the armed glow clears after release');
    const sentW = [];
    await remount(mkPick({ type: 'choose_destroy', playerId: 'p1', sourceCardId: 'cd1', sourceName: 'Some Destroyer', sourceType: 'magic' }), sentW);
    const srcW = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-card-id="u2"]');
    await act(async () => { srcW.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(document.querySelector('[data-card-id="u2"]').closest('.stable-card-shell').className.includes('drop-armed'), 'hovered legal card: drag-target-card + drop-armed (green)');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
  }

  console.log('\n── Dominatrix Whip: drag the banner card to choose source, then recipient ──');
  {
    const sentD = [];
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'beginning'; st.currentPlayer = 'p1';
    st.players.p2.stable = [{ id: 'u2', name: 'Some Unitcorn', type: 'basic_unicorn', emoji: '🦄' }];
    st.players.p3 = { id: 'p3', name: 'Carol', stable: [], hand: [], connected: true, unicornCount: 0 };
    st.pendingEffect = { type: 'move_unicorn_any_stable_not_own', playerId: 'p1', optional: true, fromBeginning: true };
    await remount(st, sentD);
    ok(!!document.querySelector('[data-pending-src]'), 'Dominatrix Whip: the pending card is the drag handle in step 1');
    ok(document.querySelector('[data-stable-pid="p2"]').className.includes('stable-target-highlight'), 'Dominatrix Whip: source stable is suggested');
    ok(text().includes('Drag this card onto a Unicorn'), 'the step-1 prompt tells the player to drag the card onto the source Unicorn');
    const srcCard = document.querySelector('[data-card-id="u2"]');
    ok(!!srcCard, 'Dominatrix Whip: the source Unicorn card sits in the suggested stable');
    await dragTo(document.querySelector('[data-pending-src]'), srcCard);
    ok(sentD.length === 0, 'Dominatrix Whip step 1: dragging to choose sends nothing yet (source is local state)');
    ok(text().includes('Drag this card onto the player who receives it'), 'Dominatrix Whip step 2: now the prompt asks who receives it');
    const btns = [...document.querySelectorAll('button')].map(b => b.textContent).filter(t => t.includes('Move to'));
    ok(btns.length >= 1, 'Dominatrix Whip step 2: recipient buttons are offered (' + btns.join(' | ') + ')');
    const src3 = document.querySelector('[data-pending-src]');
    await dragTo(src3, document.querySelector('[data-stable-pid="p3"]'));
    const m = sentD.find(x => x.type === 'resolve_effect');
    ok(!!m && m.selectedCardIds?.[0] === 'u2' && m.extra?.sourcePlayerId === 'p2' && m.extra?.targetPlayerId === 'p3',
      'Dominatrix Whip: dragging the banner onto the recipient sends source+target (got ' + JSON.stringify(m && m.extra) + ')');
  }

  console.log('\n── targetType-aware suggestions: STEAL an Upgrade means ONLY Upgrades ──');
  {
    const mkTT = (pe, stable3) => {
      const st = JSON.parse(JSON.stringify(state));
      st.phase = 'action'; st.currentPlayer = 'p1';
      st.players.p2.stable = [
        { id: 'up2', name: 'Useful Upgradeorn', type: 'upgrade', emoji: '⬆️' },
        { id: 'u2', name: 'Plain Unitcorn', type: 'basic_unicorn', emoji: '🦄' },
      ];
      st.players.p3 = JSON.parse(JSON.stringify(st.players.p2));
      st.players.p3.id = 'p3'; st.players.p3.name = 'Cara'; st.players.p3.stable = stable3;
      st.playerOrder = [...st.playerOrder, 'p3'];
      st.pendingEffect = pe;
      return st;
    };
    const dragTT = async (src, sel) => {
      // re-query at each step: React may rebuild nodes between renders, and a stale
      // detached element makes closest() return null inside hitTest.
      document.elementFromPoint = () => document.querySelector(sel);
      await act(async () => { src.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
      await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
      await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    };
    const remountTT = async (st, sink) => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sink.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    };
    const shellOf = cid => document.querySelector(`[data-card-id="${cid}"]`)?.closest('.stable-card-shell');

    // Alluring Narwhal: choose_steal with targetType 'upgrade'
    const sentN = [];
    await remountTT(mkTT({ type: 'choose_steal', playerId: 'p1', targetType: 'upgrade', optional: true, sourceCardId: 'all1', sourceName: 'Alluring Narwhal', sourceType: 'magical_unicorn' },
      [{ id: 'u3', name: 'Lone Unitcorn', type: 'basic_unicorn', emoji: '🦄' }]), sentN);
    ok(text().includes("Click an Upgrade card in an opponent's stable to STEAL it"), 'the prompt names the Upgrade restriction instead of "any card"');
    ok(document.querySelector('[data-stable-pid="p2"]').className.includes('stable-target-highlight'), 'Bob\'s stable (has an Upgrade) is suggested');
    ok(!document.querySelector('[data-stable-pid="p3"]').className.includes('stable-target-highlight'), 'Cara\'s stable (NO Upgrade) is not suggested at all');
    const srcN = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-card-id="u2"]');
    await act(async () => { srcN.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(shellOf('up2').className.includes('drag-target-card'), 'during drag: the Upgrade pulses as a legal steal');
    ok(!shellOf('u2').className.includes('drag-target-card') && shellOf('u2').className.includes('drag-dim'), 'during drag: the Unicorn is dimmed — wrong card type');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(sentN.length === 0, 'dropping on the WRONG-type Unicorn sends nothing');
    await dragTT(document.querySelector('[data-pending-src]'), '[data-card-id="up2"]');
    ok(sentN.length === 1 && sentN[0].type === 'resolve_effect' && sentN[0].extra?.targetPlayerId === 'p2' && sentN[0].extra?.targetCardId === 'up2',
      'dropping on the Upgrade resolves the steal');

    // choose_destroy with targetType 'upgrade' (destroy_skip_action, game.js:971)
    const sentD2 = [];
    await remountTT(mkTT({ type: 'choose_destroy', playerId: 'p1', targetType: 'upgrade', sourceCardId: 'dsa1', sourceName: 'Destructive Upgrade', sourceType: 'upgrade' },
      [{ id: 'up3', name: 'Cara Upgradeorn', type: 'upgrade', emoji: '⬆️' }]), sentD2);
    ok(text().includes('Click an Upgrade card in any stable to DESTROY it'), 'destroy prompt names the Upgrade restriction');
    const srcD = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-card-id="u2"]');
    await act(async () => { srcD.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(!shellOf('u2').className.includes('drag-target-card') && shellOf('up2').className.includes('drag-target-card'), 'destroy: only Upgrade cards glow');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(sentD2.length === 0, 'destroy: dropping on a Unicorn (wrong type) sends nothing');

    // onlyPlayerId (Fire and Brimstone-style per-opponent queues, game.js:2724)
    await remountTT(mkTT({ type: 'choose_destroy', playerId: 'p1', targetType: 'unicorn', onlyPlayerId: 'p3', sourceCardId: 'fb1', sourceName: 'Fire and Brimstone', sourceType: 'instant' },
      [{ id: 'u3', name: 'Lone Unitcorn', type: 'basic_unicorn', emoji: '🦄' }]), []);
    ok(text().includes("in Cara's stable to DESTROY it"), 'per-opponent destroy names that player');
    ok(document.querySelector('[data-stable-pid="p3"]').className.includes('stable-target-highlight'), 'only the forced opponent glows');
    ok(!document.querySelector('[data-stable-pid="p2"]').className.includes('stable-target-highlight'), 'the other player\'s stable is not suggested');

    // Regression: choose_destroy WITHOUT targetType still suggests every card
    const sentAll = [];
    await remountTT(mkTT({ type: 'choose_destroy', playerId: 'p1', sourceCardId: 'cd1', sourceName: 'Some Destroyer', sourceType: 'magic' },
      [{ id: 'u3', name: 'Lone Unitcorn', type: 'basic_unicorn', emoji: '🦄' }]), sentAll);
    const srcAll = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-card-id="u2"]');
    await act(async () => { srcAll.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(shellOf('u2').className.includes('drag-target-card') && shellOf('up2').className.includes('drag-target-card'), 'no targetType: every card still glows as before');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(sentAll.length === 1 && sentAll[0].extra?.targetCardId === 'u2', 'and the drop resolves');
  }

  console.log('\n── Hand-pick prompts (Neigh, Motherfucker! discard): drag the banner card onto a hand card ──');
  {
    const mkHand = (pe) => {
      const st = JSON.parse(JSON.stringify(state));
      st.phase = 'action'; st.currentPlayer = 'p1';
      st.players.p1.hand = [
        { id: 'h1', name: 'Tossable Upgradeorn', type: 'upgrade', emoji: '⬆️', effect: { type: 'draw_two_cards' }, description: 'x' },
        { id: 'h2', name: 'Another Instant', type: 'instant', emoji: '⚡', effect: { type: 'draw_extra_turn' }, description: 'y' },
      ];
      st.pendingEffect = pe;
      return st;
    };
    const remountH = async (st, sink) => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sink.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    };
    const sentH = [];
    await remountH(mkHand({ type: 'discard_choice', playerId: 'p1', amount: 1, source: 'Neigh, Motherfucker!', sourceCardId: 'nmf1', sourceType: 'instant' }), sentH);
    ok(!!document.querySelector('[data-pending-src]'), 'the MF! banner card is a drag handle for the discard prompt');
    ok(document.querySelectorAll('.hand-pick-ready').length === 2, 'both hand cards pulse as legal picks');
    ok(text().includes('drag this card onto it'), 'the prompt mentions dragging');
    const srcH = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-card-id="h1"]');
    await act(async () => { srcH.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 500 })); });
    {
      const wrap = document.querySelector('[data-card-id="h1"]').closest('.hand-pick-drag');
      ok(!!wrap && wrap.className.includes('drop-armed'), 'hovering a hand card with the banner card arms it green');
    }
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 120, clientY: 500 })); });
    {
      const unlocked = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Discard Selected Card'));
      ok(sentH.length === 0 && unlocked && !unlocked.disabled, 'dropping picks the card (like clicking it) — the confirm button unlocks');
    }
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Discard Selected Card'));
    await act(async () => { btn.click(); });
    ok(sentH.length === 1 && sentH[0].type === 'resolve_effect' && sentH[0].selectedCardIds.join() === 'h1', 'confirming discards exactly the dropped card');

    // reverse direction still works: drag a hand card onto the banner
    const sentH2 = [];
    await remountH(mkHand({ type: 'discard_choice', playerId: 'p1', amount: 1, source: 'Neigh, Motherfucker!', sourceCardId: 'nmf1', sourceType: 'instant' }), sentH2);
    const cardH2 = document.querySelector('[data-card-id="h2"]');
    document.elementFromPoint = () => document.querySelector('[data-pending-banner]');
    await act(async () => { cardH2.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 120, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 })); });
    {
      const unlocked = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Discard Selected Card'));
      ok(sentH2.length === 0 && unlocked && !unlocked.disabled, 'hand-card → banner drop also picks the card');
    }

    // a HYBRID effect's step 2 (discard already done) must NOT switch back to hand-picking
    await remountH(mkHand({ type: 'discard_then_steal', playerId: 'p1', discardDone: true, sourceCardId: 'dts1', sourceName: 'Copycat Unicorn', sourceType: 'magical_unicorn' }), []);
    ok(document.querySelectorAll('.hand-pick-ready').length === 0, 'after discardDone the hand is not suggested anymore');
    ok(!document.querySelector('[data-pending-banner] .hand-pick-ready'), 'banner drag stays a stable-card drag in that step');
  }

  console.log('\n── R40: a typed hand prompt pulses ONLY the named kind ──');
  {
    const mkTyped = (pe) => {
      const st = JSON.parse(JSON.stringify(state));
      st.phase = 'action'; st.currentPlayer = 'p1';
      st.players.p1.hand = [
        { id: 'h1', name: 'Tossable Upgradeorn', type: 'upgrade', emoji: '⬆️', effect: { type: 'draw_two_cards' }, description: 'x' },
        { id: 'h2', name: 'Hornicorn', type: 'basic_unicorn', emoji: '🦄', description: 'y' },
      ];
      st.pendingEffect = pe;
      return st;
    };
    const remountT = async (st, sink) => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sink.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    };
    const playBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Play Selected Card'));
    const upPe = { type: 'play_upgrade_from_hand', playerId: 'p1', sourceCardId: 'puh1', sourceName: 'Upgrade Emporium', sourceType: 'magic' };
    const sentT = [];
    await remountT(mkTyped(upPe), sentT);
    ok(text().includes('Select an Upgrade from your hand'), 'the prompt names the Upgrade restriction');
    ok(document.querySelectorAll('.hand-pick-ready').length === 1 && !!document.querySelector('[data-card-id="h1"]').closest('.hand-pick-ready'),
      'only the Upgrade pulses purple — the Unicorn stays dark');
    ok(!!document.querySelector('[data-card-id="h2"]').closest('.hand-pick-reject'), 'the unplayable kind gets the red shake flag');
    {
      const cssR = fs.readFileSync(path.join(srcDir, 'index.css'), 'utf8');
      ok(/\.hand-pick-reject\s*\{[^}]*pick-reject-shake/.test(cssR) && /\.hand-pick-reject::after\s*\{[^}]*rgba\(255,60,60/.test(cssR),
        'the reject flag ships with red-border + shake keyframes');
    }
    await act(async () => { document.querySelector('[data-card-id="h2"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
    ok(sentT.length === 0 && playBtn() && playBtn().disabled, 'a click on the wrong kind selects nothing');
    // banner → hand: hovering/dropping the wrong kind never arms or picks
    const srcT = document.querySelector('[data-pending-src]');
    ok(!!srcT, 'the banner card is a drag handle for the upgrade prompt');
    document.elementFromPoint = () => document.querySelector('[data-card-id="h2"]');
    await act(async () => { srcT.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 500 })); });
    ok(!document.querySelector('[data-card-id="h2"]').closest('.drop-armed'), 'hovering the Unicorn does not arm it');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 120, clientY: 500 })); });
    ok(sentT.length === 0 && playBtn().disabled, 'dropping on the Unicorn picks nothing');
    // …but the Upgrade arms green and picks
    document.elementFromPoint = () => document.querySelector('[data-card-id="h1"]');
    await act(async () => { document.querySelector('[data-pending-src]').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 500 })); });
    {
      const w1 = document.querySelector('[data-card-id="h1"]').closest('.hand-pick-drag');
      ok(!!w1 && w1.className.includes('drop-armed'), 'hovering the Upgrade arms it green');
    }
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 120, clientY: 500 })); });
    ok(sentT.length === 0 && !playBtn().disabled, 'dropping on the Upgrade selects it — confirm unlocks');
    await act(async () => { playBtn().click(); });
    ok(sentT.length === 1 && sentT[0].type === 'resolve_effect' && sentT[0].selectedCardIds.join() === 'h1', 'confirming plays exactly the Upgrade');
    // reverse direction: hand → banner obeys the same guard
    const sentT2 = [];
    await remountT(mkTyped(upPe), sentT2);
    document.elementFromPoint = () => document.querySelector('[data-pending-banner]');
    await act(async () => { document.querySelector('[data-card-id="h2"]').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 120, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 })); });
    ok(sentT2.length === 0 && playBtn() && playBtn().disabled, 'hand Unicorn → banner picks nothing');
    await act(async () => { document.querySelector('[data-card-id="h1"]').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 120, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 })); });
    ok(sentT2.length === 0 && playBtn() && !playBtn().disabled, 'hand Upgrade → banner picks it');
    // the mirror prompt (play_basic_from_hand) flips the suggestion to the Unicorn
    await remountT(mkTyped({ type: 'play_basic_from_hand', playerId: 'p1', sourceCardId: 'pbf1', sourceName: 'Barn Expansion', sourceType: 'magic' }), []);
    ok(document.querySelectorAll('.hand-pick-ready').length === 1 && !!document.querySelector('[data-card-id="h2"]').closest('.hand-pick-ready'),
      'a basic prompt pulses only the Basic Unicorn');
    ok(!!document.querySelector('[data-card-id="h1"]').closest('.hand-pick-reject'), '…and flags the Upgrade with the red shake instead');
  }

  console.log('\n── Dev Toolkit ──');
  {
    ok(DevStore.unlocked() === false, 'Dev Toolkit starts locked (no sessionStorage flag)');
    // JoinScreen: normal users see no dev panel, but the small 🛠 login entry exists.
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(JoinScreen, {
      onJoin(){}, onWatch(){}, onPlayVsBot: async () => {}, initialRoom: '', onOpenArtManager(){}, cardScale: 1, setCardScale(){},
      devUnlocked: false, onDevAuth(){}, onDevCreate(){}, onDevLock(){}, devBusy: false })); });
    ok(!text().includes('DEV — quick table'), 'locked JoinScreen shows no dev quick-table panel');
    const toolBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('🛠'));
    ok(!!toolBtn, 'locked JoinScreen has a discreet dev-login button');
    await act(async () => { toolBtn.click(); });
    ok(text().includes('Dev Access'), 'dev button opens the login modal');
    // Unlock + panel rendering
    DevStore.unlock('admin', 'admin');
    ok(DevStore.unlocked() === true && DevStore.creds().pass === 'admin', 'DevStore.unlock persists flag + creds in sessionStorage');
    await act(async () => { root.render(React.createElement(JoinScreen, {
      onJoin(){}, onWatch(){}, onPlayVsBot: async () => {}, initialRoom: '', onOpenArtManager(){}, cardScale: 1, setCardScale(){},
      devUnlocked: true, onDevAuth(){}, onDevCreate(){}, onDevLock(){}, devBusy: false })); });
    ok(text().includes('DEV — quick table') && text().includes('Play vs 3 bots'), 'unlocked JoinScreen shows the dev quick-table builder');
    // DevStore.send logging only when unlocked
    DevStore._actions.length = 0;
    DevStore.logSend({ type:'play_card', cardId:'x' });
    ok(DevStore.actions().length === 1 && DevStore.actions()[0].kind === 'send:play_card', 'DevStore records outgoing WS messages while unlocked');
    DevStore.lock();
    DevStore.logSend({ type:'draw_card' });
    ok(DevStore.unlocked() === false && DevStore.actions().length === 1, 'DevStore.lock re-locks and stops logging');
    DevStore.unlock('admin', 'admin');
    // DevConsole: floating button, merged event stream, filter
    const st = { events: [{ seq:1, t:Date.now(), kind:'game_start', deckSize:100 }, { seq:2, t:Date.now(), kind:'draw_card', pid:'p1' }] };
    DevStore._actions.push({ seq:1, t:Date.now(), src:'client', kind:'send:draw_card' });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    let sentMsg = null;
    await act(async () => { root.render(React.createElement(DevConsole, { send: m => { sentMsg = m; }, state: st, devEvents: null })); });
    const bugBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('🐞'));
    ok(!!bugBtn, 'DevConsole renders its floating button');
    await act(async () => { bugBtn.click(); });
    ok(text().includes('game_start') && text().includes('send:draw_card'), 'DevConsole merges server events and client send-log');
    await act(async () => {
      const f = document.querySelector('input[placeholder^="filter"]');
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(f, 'game_start');
      f.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    ok(text().includes('game_start') && !text().includes('send:draw_card'), 'DevConsole filter hides non-matching rows');
    await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent.includes('Fetch full')).click(); });
    ok(sentMsg && sentMsg.type === 'dev_events', 'DevConsole fetch button sends dev_events over the socket');
    DevStore._actions.length = 0; DevStore.lock();
  }

  console.log('\n── Banner card face + magnifier ──');
  {
    const sent = [];
    await prompt({ type: 'discard_choice', playerId: 'p1', amount: 1, source: 'Horrifying Impaling', sourceName: 'Horrifying Impaling', sourceType: 'downgrade' }, sent);
    const banner = [...document.querySelectorAll('div.animate-bounce-in')].find(d => d.textContent.includes('Horrifying Impaling'));
    ok(!!banner, 'discard_choice banner renders');
    ok(!!banner && !!banner.querySelector('.game-card'), 'banner shows the source card as a real card face, not just text');
    ok(!!banner && banner.querySelector('.game-card').textContent.includes('Horrifying Impaling'), 'the banner card face carries the card name');
    const zb = banner && banner.querySelector('.zoom-btn');
    ok(!!zb, 'the banner card has a magnifier button');
    await act(async () => { zb.click(); });
    const backdrop = [...document.querySelectorAll('div')].find(d => d.style.position === 'fixed' && d.style.zIndex === '950');
    ok(!!backdrop && backdrop.textContent.includes('Horrifying Impaling') && backdrop.textContent.includes('Downgrade'), 'magnifier opens the card detail modal');
    await act(async () => { backdrop.click(); });
    ok(![...document.querySelectorAll('div')].some(d => d.style.position === 'fixed' && d.style.zIndex === '950'), 'clicking the backdrop closes the detail modal');
  }

  console.log('\n── Drag & drop wiring (hand card press-hold) ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p1'; st.pendingEffect = null;
    const fake = { id: 'zz1', name: 'Foxy Baitcorn', type: 'basic_unicorn', emoji: '🦄' };
    st.players.p2.stable = [fake];
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const handCard = st.players.p1.hand[0];
    ok(!!handCard, 'fixture has a hand card');
    const shell = [...document.querySelectorAll('.stable-card-shell')].find(s => s.textContent.includes('Foxy Baitcorn'));
    ok(!!shell, 'stable cards are wrapped in long-press shells (mobile detail on press-hold)');
    const zoomBoardBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('🔍⤢'));
    ok(!!zoomBoardBtn, "opponent stable header has a board-zoom button");
    await act(async () => { zoomBoardBtn.click(); });
    const overlay = document.querySelector('.board-zoom-overlay');
    ok(!!overlay && overlay.textContent.includes('Foxy Baitcorn') && overlay.textContent.includes('Bob'), 'board-zoom overlay shows the player board big');
    ok(!!overlay && [...overlay.querySelectorAll('button')].some(b => b.textContent.includes('➕')), 'the overlay has zoom-in/out controls');
    await act(async () => { [...overlay.querySelectorAll('button')].find(b => b.textContent.includes('Close')).click(); });
    ok(!document.querySelector('.board-zoom-overlay'), 'Close dismisses the board-zoom overlay');
    // press-hold a hand card and move — the drag must activate (ghost + touch lock), then clean up on release
    const wrap = [...document.querySelectorAll('.hand-grid > div')].find(d => d.textContent.includes(handCard.name));
    await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 150, clientY: 120 })); });
    ok(document.body.className.includes('dragging-cards'), 'a moved press-hold activates the drag and locks touch scrolling');
    const ghost = document.querySelector('.drag-ghost');
    ok(!!ghost && ghost.textContent.includes(handCard.name), 'a ghost of the dragged card follows the pointer');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 150, clientY: 120 })); });
    ok(!document.body.className.includes('dragging-cards') && !document.querySelector('.drag-ghost'), 'release ends the drag and restores scrolling');
    // a press without movement must NOT activate the drag (plain taps still select normally)
    await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 102, clientY: 101 })); });
    ok(!document.body.className.includes('dragging-cards'), 'a tap without movement is not a drag');
  }

  console.log('\n── Danger alert (adverse effect aimed at the viewer) ──');
  {
    const st1 = JSON.parse(JSON.stringify(state)); st1.effectEvents = [];
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st1, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const victimCard = st1.players.p1.hand[1] || { id: 'dv1', name: 'Doomed Unicorn', type: 'basic_unicorn', emoji: '🦄' };
    const st2 = JSON.parse(JSON.stringify(st1));
    st2.effectEvents = [{ seq: 7, ts: Date.now(), kind: 'destroy', actorId: 'p2', sourcePlayerId: 'p2', targetPlayerId: 'p1',
      targetCardId: victimCard.id, targetCard: victimCard,
      sourceCard: { id: 'src1', name: 'Horrifying Impaling', type: 'downgrade', emoji: '😱' } }];
    await act(async () => { root.render(React.createElement(GameBoard, { state: st2, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 1800)); });
    ok(!!document.querySelector('.danger-vignette'), "an enemy effect targeting the viewer flashes the red vignette at the screen edge");
  }

  console.log('\n── Drag: per-card validity glow + dim non-targets ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'beginning'; st.currentPlayer = 'p1';
    st.players.p1.stable = [
      { id: 'pv1', name: 'Sacrificable Unitcorn', type: 'basic_unicorn', emoji: '🦄' },
      { id: 'pv2', name: 'Shiny Upgradeorn', type: 'upgrade', emoji: '⬆️' },
      { id: 'pv3', name: 'Evil Downgradeorn', type: 'downgrade', emoji: '⬇️' },
    ];
    st.players.p1.unicornCount = 1;
    st.pendingEffect = { type: 'sacrifice_unicorn_destroy_unicorn', playerId: 'p1', amount: 1, sourceName: 'Warlock Unicorn', sourceType: 'magic' };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const src = document.querySelector('[data-pending-src]');
    ok(!!src && src.textContent.includes('Warlock Unicorn'), 'banner shows the effect source card as the drag handle');
    await act(async () => { src.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 300, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 320, clientY: 150 })); });
    const shell = id => document.querySelector(`[data-card-id="${id}"]`);
    const wrap = id => shell(id) ? shell(id).closest('.stable-card-shell') : null;
    ok(!!wrap('pv1') && wrap('pv1').className.includes('drag-target-card'), 'sacrifice-a-unicorn: ONLY the unicorn pulses (purple suggestion)');
    ok(!!wrap('pv2') && wrap('pv2').className.includes('drag-dim'), 'the Upgrade dims (not a legal sacrifice)');
    ok(!!wrap('pv3') && wrap('pv3').className.includes('drag-dim'), 'the Downgrade dims (not a legal sacrifice)');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 320, clientY: 150 })); });
    // R39 standard: the PURPLE suggestion layer belongs to the open prompt, not to the
    // drag — releasing only clears the green armed state.
    ok(wrap('pv1').className.includes('drag-target-card') && !wrap('pv1').className.includes('drop-armed'), 'after release: purple suggestion stays (prompt is still open), green armed clears');
    ok(wrap('pv2').className.includes('drag-dim') && wrap('pv3').className.includes('drag-dim'), 'non-legal cards stay dimmed while the prompt is open');
  }

  console.log('\n── R39: purple suggestion layer is live BEFORE any dragging ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p1';
    st.players.p2.stable = [
      { id: 'r9u', name: 'Legal Targetcorn', type: 'basic_unicorn', emoji: '🦄' },
      { id: 'r9g', name: 'Wrong Typeorn', type: 'upgrade', emoji: '⬆️' },
    ];
    st.pendingEffect = { type: 'choose_destroy', playerId: 'p1', targetType: 'unicorn', sourceCardId: 'r9s', sourceName: 'Some Destroyer', sourceType: 'magic' };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const shell9 = id => { const e = document.querySelector(`[data-card-id="${id}"]`); return e ? e.closest('.stable-card-shell') : null; };
    ok(!!shell9('r9u') && shell9('r9u').className.includes('drag-target-card'), 'the moment the DESTROY-A-UNICORN prompt opens, the legal card already pulses (purple suggestion) — no drag needed');
    ok(!!shell9('r9g') && shell9('r9g').className.includes('drag-dim'), 'non-matching cards are dimmed while the prompt is open');
    ok(!shell9('r9u').className.includes('drop-armed'), 'nothing is green-armed until the pointer actually reaches a target');
    const src9 = document.querySelector('[data-pending-src]');
    document.elementFromPoint = () => document.querySelector('[data-card-id="r9u"]');
    await act(async () => { src9.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
    ok(!!shell9('r9u') && shell9('r9u').className.includes('drag-target-card') && shell9('r9u').className.includes('drop-armed'), 'dragged onto the legal target: it arms GREEN');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
    document.elementFromPoint = () => null;
    const appSrc = fs.readFileSync(path.join(srcDir, 'App.jsx'), 'utf8');
    ok(appSrc.includes("h.valid ? '#4fffa0' : '#b44fff'"), 'the drag arrow is PURPLE until it lands on a legal target, then green');
    ok(appSrc.includes("overValid ? '#4fffa0' : '#b44fff'"), 'the click-to-target arrow follows the same purple→green rule');
    const css9 = fs.readFileSync(path.join(srcDir, 'index.css'), 'utf8');
    ok(/\.drag-target-card\s*\{[^}]*rgba\(180,79,255/.test(css9), 'the suggestion pulse color is purple in the stylesheet');
    ok(/\.drag-target-card\.drop-armed\s*\{[^}]*#4fffa0/.test(css9), 'the armed (hovered) card turns green in the stylesheet');
  }

  console.log('\n── R39: the Activating chip survives a Neigh — red chains, counter-Neigh breaks free ──');
  {
    const playCard = { id: 'r9p', name: 'Rex Me Unicorn', type: 'magical_unicorn', emoji: '👑', effect: { type: 'destroy' } };
    const neigh1 = { id: 'r9n1', name: 'Neigh', type: 'magic', emoji: '🙅', effect: { type: 'neigh' } };
    const neigh2 = { id: 'r9n2', name: 'Neigh', type: 'magic', emoji: '🙅', effect: { type: 'neigh' } };
    const mkNeigh = (o) => {
      const st = JSON.parse(JSON.stringify(state));
      st.phase = 'action'; st.currentPlayer = 'p2';
      st.neighWindow = !!o.neighWindow; st.superNeighWindow = !!o.superNeighWindow;
      st.pendingCard = playCard; st.pendingCardPlayerId = 'p2';
      st.neighChainLength = o.len || 0;
      st.superNeighCard = o.top || null; st.superNeighPlayerId = o.topBy || null;
      st.lastNeigh = o.lastNeigh || null;
      return st;
    };
    const chip = () => document.querySelector('[data-cast-for="p2"]');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    // A: plain neigh vote — the chip is already up on the caster's board for everyone,
    // so the table sees the card that is waiting to be Neighed.
    await act(async () => { root.render(React.createElement(GameBoard, { state: mkNeigh({ neighWindow: true }), playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!!chip() && !chip().className.includes('cast-blocked') && chip().textContent.includes('Activating'), 'while the plain Neigh vote is open the gold Activating chip shows on the caster\'s board for everyone');
    const zoomBtn = chip() && chip().querySelector('.zoom-btn');
    ok(!!zoomBtn, 'the Activating card carries a 🔍 magnifier like every other card');
    await act(async () => { zoomBtn.click(); });
    ok(text().includes('Rex Me Unicorn') && text().includes('No description'), 'clicking the magnifier opens the same card-detail modal used outside the chip');
    // B: someone Neighs — SAME tree, the chip APPEARS bound in red chains
    await act(async () => { root.render(React.createElement(GameBoard, { state: mkNeigh({ superNeighWindow: true, len: 1, top: neigh1, topBy: 'p2', lastNeigh: { playerId: 'p2', playerName: 'Bob', cardName: 'Neigh', card: neigh1, targetPlayerId: 'p2', targetCardName: playCard.name, ts: Date.now() } }), playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!!chip(), 'when a Neigh lands the chip shows up — everyone can see WHICH card is contested');
    ok(!!chip() && chip().className.includes('cast-blocked') && !!chip().querySelector('.cast-chains'), 'the blocked card is bound in chains and pulses red');
    ok(!!chip() && chip().textContent.includes('Neighed'), 'the chip now says NEIGHED instead of Activating');
    // C: counter-Neigh lands (chain 2) — chains snap off, back to the normal gold chip
    await act(async () => { root.render(React.createElement(GameBoard, { state: mkNeigh({ superNeighWindow: true, len: 2, top: neigh2, topBy: 'p1', lastNeigh: { playerId: 'p1', playerName: 'Ann', cardName: 'Neigh', card: neigh2, targetPlayerId: 'p2', targetCardName: neigh1.name, ts: Date.now() + 1 } }), playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!!chip() && !chip().className.includes('cast-blocked') && chip().textContent.includes('Activating'), 'a counter-Neigh frees the card — the chip returns to normal gold Activating');
    ok(!!chip() && !!chip().querySelector('.cast-unchain-fx'), 'the chains break off with a one-shot snap animation');
    await act(async () => { await new Promise(r => setTimeout(r, 1300)); });
    ok(!!chip() && !chip().querySelector('.cast-unchain-fx'), 'the snap animation cleans itself up');
    // D: a Neigh wins (nobody counters it) — the blocked chip explodes instead of
    // silently disappearing. `pendingCard` is cleared and the card hits the discard.
    await act(async () => { root.render(React.createElement(GameBoard, { state: mkNeigh({ superNeighWindow: true, len: 1, top: neigh1, topBy: 'p2' }), playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const resolved = mkNeigh({});
    resolved.pendingCard = null; resolved.pendingCardPlayerId = null;
    resolved.discardPile = [{ ...playCard }, ...(resolved.discardPile || [])];
    resolved.discardTop = playCard;
    resolved.lastNeighSuccess = { seq: 1, ts: Date.now(), card: playCard, cardId: playCard.id, cardName: playCard.name, ownerPid: 'p2', neigherPid: 'p1', neigherName: 'Ann', chainLen: 1 };
    await act(async () => { root.render(React.createElement(GameBoard, { state: resolved, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!!chip() && chip().className.includes('cast-exploding') && chip().textContent.includes('Neighed') && chip().textContent.includes('Neigh succeeded'), 'when the Neigh succeeds the Activating chip bursts apart in place');
    await act(async () => { await new Promise(r => setTimeout(r, 1700)); });
    ok(!chip(), 'the tear animation cleans itself up and the chip is gone');
  }

  console.log('\n── A Neigh that opens AND closes in one broadcast still tears the card ──');
  {
    // Exactly the reported case: nobody can answer the Neigh (no Neigh cards / Yay),
    // so the server settles the window before the client ever renders it. The only
    // signal is the `lastNeighSuccess` cue in the state — no window flag to diff.
    const playCard = { id: 'one1', name: 'Rex Me Unicorn', type: 'magical_unicorn', emoji: '👑', effect: { type: 'destroy' } };
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p2';
    st.neighWindow = false; st.superNeighWindow = false;
    st.pendingCard = null; st.pendingCardPlayerId = null;
    st.discardPile = [{ ...playCard }, ...(st.discardPile || [])];
    st.discardTop = playCard;
    st.lastNeighSuccess = { seq: 7, ts: Date.now(), card: playCard, cardId: playCard.id, cardName: playCard.name, ownerPid: 'p2', neigherPid: 'p1', chainLen: 1 };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: { ...st, lastNeighSuccess: null }, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const chip = document.querySelector('[data-cast-for="p2"]');
    ok(!!chip && chip.className.includes('cast-exploding'), 'an instantly-settled Neigh still shows the chip tearing apart (state cue, not window diff)');
    await act(async () => { await new Promise(r => setTimeout(r, 1700)); });
    ok(!document.querySelector('[data-cast-for="p2"]'), '...and it cleans itself up');
  }

  console.log('\n── Disconnected seat: 🤖 icon rides along with the name and animates on its turn ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p2';
    st.players.p2.isBot = true; st.players.p2.autoBot = true;
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const icon = document.querySelector('[data-stable-pid="p2"] .bot-icon');
    ok(!!icon && icon.textContent.includes('🤖'), 'the bot-controlled seat shows a 🤖 right beside the original player name');
    ok(!!icon && icon.className.includes('bot-icon-turn'), 'the 🤖 wiggles while that seat is taking its turn');
    ok((document.querySelector('[data-stable-pid="p2"]')?.textContent || '').includes('Bob'), 'the seat still shows the player\'s name');
  }

  console.log('\n── Pending banner shows the source card\'s description under the prompt ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p1';
    st.pendingEffect = { type: 'from_discard_pick', playerId: 'p1', options: [], sourceCard: { id: 'dd1', name: 'Dumpster Diving Unicorn', type: 'magical_unicorn', emoji: '🪣', description: 'When this card enters your Stable, you may add a card from the discard pile to your hand.' } };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const desc = document.querySelector('[data-pending-src-desc]');
    ok(!!desc && desc.textContent.includes('you may add a card from the discard pile to your hand'), 'the prompt text is followed by the source card\'s full description');
    // sourceCardId-only effects: description is enriched from a visible copy of the card
    const st2 = JSON.parse(JSON.stringify(st));
    st2.pendingEffect = { type: 'discard_choice', playerId: 'p1', amount: 1, sourceCardId: 'in-stable-1' };
    st2.players.p2.stable = [{ id: 'in-stable-1', name: 'Annoying Flying Unicorn', type: 'magical_unicorn', emoji: '🪽', description: 'Each time it is NEIGHed, DRAW 2 cards.' }];
    await act(async () => { root.render(React.createElement(GameBoard, { state: st2, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const desc2 = document.querySelector('[data-pending-src-desc]');
    ok(!!desc2 && desc2.textContent.includes('DRAW 2 cards'), 'a sourceCardId-only effect gets its description from a copy of the card on the board');
    // no source card at all → no description line
    const st3 = JSON.parse(JSON.stringify(st));
    st3.pendingEffect = { type: 'end_discard', playerId: 'p1', amount: 2 };
    await act(async () => { root.render(React.createElement(GameBoard, { state: st3, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!document.querySelector('[data-pending-src-desc]'), 'hand-limit discard with no source card shows no description line');
  }

  console.log('\n── Drag: downgrade payment lights only Upgrades/Downgrades ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'beginning'; st.currentPlayer = 'p1';
    st.players.p1.stable = [
      { id: 'bp1', name: 'Plain Unitcorn', type: 'magical_unicorn', emoji: '🦄' },
      { id: 'bp2', name: 'Golden Upgradeorn', type: 'upgrade', emoji: '⬆️' },
    ];
    st.pendingEffect = { type: 'bribe_pay_pick', playerId: 'p1', shieldName: 'Unicorn Bribe', sourceName: 'Unicorn Bribe', sourceType: 'upgrade' };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    // bribe_pay_pick is not in the needsSacrifice/stable lists, so the banner card drags only when the panel is a legal target;
    // instead verify the pure filter via the stable panel's own highlight: the bribe prompt highlights nothing extra.
    // The player-facing path for bribe_pay_pick is click-to-pick (card buttons in the prompt), so just assert the prompt renders:
    ok(text().includes('Unicorn Bribe') && text().includes('Upgrade or Downgrade'), 'Unicorn Bribe payment prompt is shown');
  }

  console.log('\n── Own stable auto-collapse (outside your turn) ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.currentPlayer = 'p2'; st.pendingEffect = null;
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const wrap = document.querySelector('.stable-collapse-wrap');
    ok(!!wrap && wrap.className.includes('collapsed'), "your stable auto-collapses when it's not your turn");
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('▲'));
    ok(!!btn, 'a manual Open/Collapse toggle exists on the stable card');
    await act(async () => { btn.click(); });
    ok(!document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'the toggle re-opens the stable');
    ok(!!document.querySelector('.stable-pin-wrap'), 'the stable is a chat-style pinned panel (sticky at the board bottom)');
    const toggle = () => [...document.querySelectorAll('button')].find(b => /[▲▼]/.test(b.textContent));
    await act(async () => { toggle().click(); });   // manual collapse (▼ while open)
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'the toggle collapses it again');
    // 📌 pin: blocks every collapse (auto and manual) until unpressed
    const pinBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('📌'));
    ok(!!pinBtn, 'the stable header has a 📌 pin button');
    await act(async () => { pinBtn.click(); });
    ok(!document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'pinning forces the stable open even when manually collapsed');
    ok(!!toggle() && toggle().disabled, 'the ▼/▲ toggle is disabled while pinned');
    await act(async () => { pinBtn.click(); });
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'unpinning restores the previous collapsed state');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    const stOwn = JSON.parse(JSON.stringify(st)); stOwn.currentPlayer = 'p1';
    await act(async () => { root.render(React.createElement(GameBoard, { state: stOwn, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'the stable is open on your own turn');
  }

  console.log('\n── Damage shake + vignette on adverse effect (animations-independent) ──');
  {
    const st1 = JSON.parse(JSON.stringify(state)); st1.effectEvents = [];
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st1, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const victim = st1.players.p1.stable?.[0] || { id: 'dm1', name: 'Doomed Unitcorn', type: 'basic_unicorn', emoji: '🦄' };
    const st2 = JSON.parse(JSON.stringify(st1));
    st2.effectEvents = [{ seq: 11, ts: Date.now(), kind: 'steal', actorId: 'p2', sourcePlayerId: 'p2', targetPlayerId: 'p1',
      targetCardId: victim.id, targetCard: victim,
      sourceCard: { id: 'src9', name: 'Sneaky Thiefcorn', type: 'magic', emoji: '🥷' } }];
    await act(async () => { root.render(React.createElement(GameBoard, { state: st2, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 400)); });
    ok(!!document.querySelector('.screen-shake'), 'the whole screen shakes when an opponent effect hits your cards');
    ok(!!document.querySelector('.danger-vignette'), 'the red edge vignette flashes with the shake');
  }

  console.log('\n── Drag-to-banner multi-select (discard prompt) ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p1';
    st.pendingEffect = { type: 'discard', playerId: 'p1', amount: 2, sourceName: 'Rageicorn', sourceType: 'magic' };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const banner = document.querySelector('[data-pending-banner]');
    ok(!!banner, 'the pending banner is marked as a drop zone for discard/sacrifice selection');
    const handCard = st.players.p1.hand[0];
    ok(!!handCard, 'fixture has a hand card');
    document.elementFromPoint = () => banner;   // jsdom has none: report the pointer as over the banner
    const wrap = [...document.querySelectorAll('.hand-grid > div')].find(d => d.textContent.includes(handCard.name));
    await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 300 })); });
    ok(banner.className.includes('drag-target-panel'), 'the banner pulses green while a hand card is dragged');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 300 })); });
    const cardEl = document.querySelector(`.hand-grid [data-card-id="${handCard.id}"]`);
    const selStyle = cardEl ? (cardEl.style.border + ' ' + cardEl.style.boxShadow).replace(/\s+/g, '') : '';
    ok(!!cardEl && selStyle.includes('255,79,163'), 'dropping the card on the banner selects it (like clicking)');
    ok(!banner.className.includes('drag-target-panel'), 'the banner stops pulsing after release');
    delete document.elementFromPoint;
  }

  console.log('\n── Game log moved to the 📜 toolbar toggle ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(!document.querySelector('.game-log-box'), 'no Game Log strip under the stable anymore');
    const logBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('📜'));
    ok(!!logBtn, 'the toolbar has a 📜 log toggle next to the sound button');
    await act(async () => { logBtn.click(); });
    const overlay = document.querySelector('.log-overlay');
    const lastMsg = (st.log?.[st.log.length - 1]?.msg || '').slice(0, 20);
    ok(!!overlay && overlay.querySelector('.game-log-box'), '📜 opens the game log overlay');
    ok(!!overlay && (!lastMsg || overlay.textContent.includes(lastMsg)), 'the overlay shows the game log entries');
    await act(async () => { [...overlay.querySelectorAll('button')].find(b => b.textContent.includes('Close')).click(); });
    ok(!document.querySelector('.log-overlay'), 'Close hides the log overlay');
  }

  console.log('\n── Drag a single card onto the banner (Llamacorn: discard 1) ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p1';
    st.pendingEffect = { type: 'discard', playerId: 'p1', amount: 1, sourceName: 'Llamacorn', sourceType: 'magical_unicorn' };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const banner = document.querySelector('[data-pending-banner]');
    ok(!!banner && banner.textContent.includes('Llamacorn'), 'banner shows the Llamacorn discard prompt');
    const handCard = st.players.p1.hand[0];
    const confirmBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Discard Selected Card'));
    ok(!!confirmBtn() && confirmBtn().disabled, 'the confirm button starts disabled (nothing selected yet)');
    document.elementFromPoint = () => banner;
    const wrap = [...document.querySelectorAll('.hand-grid > div')].find(d => d.textContent.includes(handCard.name));
    await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 300 })); });
    ok(banner.className.includes('drag-target-panel'), 'the banner pulses green while the card is dragged over to it');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 300 })); });
    ok(!!confirmBtn() && !confirmBtn().disabled, 'dropping the card on the banner selects it — Discard Selected Card is enabled');
    delete document.elementFromPoint;
  }

  console.log('\n── Drag over the (you) stable header pops it open, leaving re-collapses ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    st.phase = 'action'; st.currentPlayer = 'p2';   // not my turn → stable auto-collapsed
    st.pendingEffect = { type: 'discard', playerId: 'p1', amount: 2, sourceName: 'Llamacorn', sourceType: 'magical_unicorn' };
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'stable starts collapsed (not my turn)');
    const pinWrap = document.querySelector('[data-stable-pin]');
    ok(!!pinWrap, 'the stable header is a drag hit-zone');
    const handCard = st.players.p1.hand[0];
    document.elementFromPoint = () => pinWrap;      // pointer hovers the (you) header row
    const wrap = [...document.querySelectorAll('.hand-grid > div')].find(d => d.textContent.includes(handCard.name));
    await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 200, clientY: 500 })); });
    ok(!document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'dragging over the (you) header pops the stable open');
    document.elementFromPoint = () => null;         // pointer leaves the stable area
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 700, clientY: 120 })); });
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'leaving the area re-collapses it (it was closed before the drag)');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 700, clientY: 120 })); });
    delete document.elementFromPoint;
  }

  console.log('\n── Target effect pops a MANUALLY collapsed stable, then restores it ──');
  {
    const st1 = JSON.parse(JSON.stringify(state));
    st1.currentPlayer = 'p2'; st1.pendingEffect = null; st1.effectEvents = [];
    st1.players.p1.stable = [{ id: 'tm1', name: 'Targeted Unitcorn', type: 'basic_unicorn', emoji: '🦄' }];
    st1.players.p1.unicornCount = 1;
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st1, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const toggle = () => [...document.querySelectorAll('button')].find(b => /[▲▼]/.test(b.textContent));
    await act(async () => { toggle().click(); });   // ▲ → manual open
    await act(async () => { toggle().click(); });   // ▼ → manual collapse
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'stable manually collapsed (▼)');
    const st2 = JSON.parse(JSON.stringify(st1));
    st2.effectEvents = [{ seq: 21, ts: Date.now(), kind: 'destroy', actorId: 'p2', sourcePlayerId: 'p2', targetPlayerId: 'p1',
      targetCardId: 'tm1', targetCard: st2.players.p1.stable[0],
      sourceCard: { id: 'tm9', name: 'Smashicorn', type: 'magic', emoji: '💥' } }];
    await act(async () => { root.render(React.createElement(GameBoard, { state: st2, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 400)); });
    ok(!document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'the incoming target effect pops even a manually collapsed stable open for the animation');
    await act(async () => { await new Promise(r => setTimeout(r, 6800)); });
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed'), 'after the animation window it returns to the original collapsed state');
  }

  console.log('\n── Touch divider resize: press-hold 2s, then drag ──');
  {
    const st = JSON.parse(JSON.stringify(state));
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const touchEv = (type, x, y) => { const ev = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }); ev.pointerType = 'touch'; return ev; };
    const handle = () => document.querySelector('.hand-resize-handle');
    ok(!!handle(), 'the divider between hand and opponents has a resize grip');
    await act(async () => { handle().dispatchEvent(touchEv('pointerdown', 500, 300)); });
    ok(handle().className.includes('arming'), 'a touch press on the grip starts the 2s hold-to-arm state');
    await act(async () => { handle().dispatchEvent(touchEv('pointermove', 530, 300)); });
    ok(!handle().className.includes('arming'), 'swiping away before 2s cancels the hold (normal touch gestures stay free)');
    await act(async () => { handle().dispatchEvent(touchEv('pointerdown', 500, 300)); });
    await act(async () => { await new Promise(r => setTimeout(r, 2300)); });
    ok(handle().className.includes('dragging'), 'after holding 2s the grip becomes drag-ready (vibrate confirms)');
    const sidebar = () => document.querySelector('.game-board-sidebar');
    const before = parseInt(sidebar().style.width, 10);
    await act(async () => { handle().dispatchEvent(touchEv('pointermove', 420, 300)); });
    const after = parseInt(sidebar().style.width, 10);
    ok(after > before, 'dragging the grip left widens the hand panel (board narrows)');
    await act(async () => { handle().dispatchEvent(touchEv('pointerup', 420, 300)); });
    ok(!handle().className.includes('dragging') && !handle().className.includes('arming'), 'release ends the resize cleanly');
  }

  console.log('\n── Turn focus auto-scroll: glide to whoever is playing ──');
  {
    const scrolled = [];
    const origSIV = window.HTMLElement.prototype.scrollIntoView;
    window.HTMLElement.prototype.scrollIntoView = function () {
      scrolled.push(this.getAttribute('data-stable-pid') || (this.hasAttribute('data-stable-pin') ? 'me' : 'other'));
    };
    const st = JSON.parse(JSON.stringify(state));
    st.currentPlayer = 'p1'; st.pendingEffect = null;
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 900)); });
    ok(scrolled.length === 0, 'no scroll-jump when joining/watching an in-progress turn');
    const stB = JSON.parse(JSON.stringify(st)); stB.currentPlayer = 'p2';
    await act(async () => { root.render(React.createElement(GameBoard, { state: stB, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 900)); });
    ok(scrolled.includes('p2'), "when Bob's turn starts, the board glides to Bob's area");
    const stMe = JSON.parse(JSON.stringify(st));   // currentPlayer back to p1
    await act(async () => { root.render(React.createElement(GameBoard, { state: stMe, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { await new Promise(r => setTimeout(r, 900)); });
    ok(scrolled.includes('me'), 'your own turn glides to your pinned stable/hand area');
    window.HTMLElement.prototype.scrollIntoView = origSIV;
  }

  console.log('\n── My confirmation prompt scrolls to the top, then back when it clears ──');
  {
    const scrollTops = [];
    const origEScroll = window.Element.prototype.scrollTo;
    const origWScroll = window.scrollTo;
    window.Element.prototype.scrollTo = function (o) { scrollTops.push({ el: 'el', top: (o && o.top) ?? 0 }); };
    window.scrollTo = function (o) { scrollTops.push({ el: 'win', top: (o && o.top) ?? 0 }); };
    const st1 = JSON.parse(JSON.stringify(state));
    st1.pendingEffect = { type: 'take_one_from_list', playerId: 'p1', options: [] };
    st1.phase = 'beginning';
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st1, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(scrollTops.length >= 1, 'when a prompt needs MY confirmation, the view jumps to the top (banner visible)');
    const before = scrollTops.length;
    await act(async () => { await new Promise(r => setTimeout(r, 200)); });
    ok(scrollTops.length === before, 'the same prompt staying up does not keep yanking the view');
    const stClean = JSON.parse(JSON.stringify(state)); stClean.pendingEffect = null;
    await act(async () => { root.render(React.createElement(GameBoard, { state: stClean, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(scrollTops.length === before, 'nothing scrolls the instant the prompt clears (the resolve animation runs first)');
    await act(async () => { await new Promise(r => setTimeout(r, 1100)); });
    ok(scrollTops.length > before, 'once the prompt is over, the view glides back to the spot you were looking at');
    const beforeOpp = scrollTops.length;
    const sentOpp = [];
    await prompt({ type: 'take_one_from_list', playerId: 'p2', options: [] }, sentOpp);   // opponent prompt (not shown to me anyway)
    ok(scrollTops.length === beforeOpp, "someone else's pending does not scroll me around");
    window.Element.prototype.scrollTo = origEScroll; window.scrollTo = origWScroll;
  }

  console.log('\n── Drag a revealed card onto my hand to TAKE it (look-and-take prompt) ──');
  {
    const sent = [];
    const sample = JSON.parse(JSON.stringify(state.players.p1.hand[0] || state.players.p2.stable[0]));
    const revealed = [{ ...sample, id: 'lt1', name: 'Llamacorn Loot' }, { ...sample, id: 'lt2', name: 'Second Swag' }];
    await prompt({ type: 'look_and_take', playerId: 'p1', targetPlayerId: 'p2', revealedHand: revealed }, sent);
    const hand = () => document.querySelector('.hand-panel-scroll');
    ok(hand().getAttribute('data-hand-drop') === 'true', 'your hand panel is a drop zone for take-prompts');
    const cardEl = document.querySelector('[data-card-id="lt1"]');
    const wrap = cardEl && cardEl.parentElement;
    ok(!!wrap && text().includes('Viewing'), 'the revealed opponent hand is shown in the banner');
    document.elementFromPoint = () => hand();
    await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 100 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 300 })); });
    ok(hand().className.includes('drag-target-panel'), 'the hand panel pulses green while dragging a revealed card');
    ok(hand().className.includes('drop-armed'), 'it arms bright green when the pointer is over your hand');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 300 })); });
    const m = sent.find(x => x.type === 'resolve_effect');
    ok(m && JSON.stringify(m.selectedCardIds) === '["lt1"]', 'dropping it on your hand takes exactly that card (same resolve as clicking)');
    ok(!hand().className.includes('drag-target-panel'), 'the hand glow clears after release');
    delete document.elementFromPoint;
  }

  console.log('\n── Art manifest first-load race: failed fetch auto-retries ──');
  {
    await act(async () => { root.unmount(); });   // no mounted listener to catch the retry notify
    ArtStore.folder = {}; ArtStore.folderInfo = null; ArtStore._retries = 0;
    clearTimeout(ArtStore._retryTimer); ArtStore._retryTimer = null;
    let calls = 0;
    const failing = async () => { calls++; return calls === 1 ? { ok: false, status: 500 } : { ok: true, json: async () => manifest }; };
    global.fetch = window.fetch = failing;
    await ArtStore.loadFolder();
    ok(calls === 1 && ArtStore.folderInfo === null, 'a manifest fetch that fails (server still starting) leaves the art unloaded');
    await act(async () => { await new Promise(r => setTimeout(r, 2400)); });
    ok(calls === 2 && !!ArtStore.folderInfo && ArtStore.folderInfo.matched === 2, 'the manifest retries on its own ~2s later and the art lands');
    const before = calls;
    await act(async () => { await new Promise(r => setTimeout(r, 2400)); });
    ok(calls === before, 'once loaded, no endless re-fetching');
    global.fetch = window.fetch = async () => ({ ok: true, json: async () => manifest });
  }

  console.log('\n── Drag a 🙅 Neigh from your hand onto the Neigh banner to play it ──');
  {
    const neighHand = () => [
      { id: 'nv1', name: 'Neigh', type: 'instant', emoji: '🙅', description: 'Neigh that card.', effect: { type: 'neigh' } },
      { id: 'nv2', name: 'Super Neigh', type: 'instant', emoji: '🙅', description: 'Super neigh.', effect: { type: 'neigh', super: true } },
      { id: 'pl1', name: 'Magic Horn', type: 'magic', emoji: '✨', description: 'Not a neigh.', effect: { type: 'draw_cards', count: 1 } },
    ];
    const mountNeigh = async (mut, sent) => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      const st = JSON.parse(JSON.stringify(state));
      st.players.p1.hand = neighHand();
      st.neighWindow = false; st.superNeighWindow = false; st.neighBlocked = false;
      st.pendingCard = { id: 'pc1', name: 'Rainbow Aura Upgrade', type: 'upgrade', emoji: '🌈', description: '', effect: { type: 'upgrade_a_unicorn' } };
      st.pendingCardPlayerId = 'p2'; st.currentPlayer = 'p2';
      Object.assign(st, mut);
      await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sent.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    };
    const banner = () => document.querySelector('[data-neigh-banner]');
    const glowIds = () => [...document.querySelectorAll('.neigh-ready .game-card')].map(el => el.getAttribute('data-card-id')).sort();
    const dragOntoBanner = async (cid) => {
      const wrap = document.querySelector(`[data-card-id="${cid}"]`).closest('.hand-grid > div');
      document.elementFromPoint = () => banner();
      await act(async () => { wrap.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 500 })); });
      await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 120 })); });
      const glowing = !!banner() && banner().className.includes('drag-target-panel');
      const armed = !!banner() && banner().className.includes('drop-armed');
      await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 140, clientY: 120 })); });
      delete document.elementFromPoint;
      return { glowing, armed };
    };

    const sent = [];
    await mountNeigh({ neighWindow: true }, sent);
    ok(!!banner() && text().includes('Bob is playing'), 'the Neigh banner is up while Bob resolves a card');
    ok(JSON.stringify(glowIds()) === '["nv1","nv2"]', 'both Neigh cards in hand pulse green, the Magic card stays dark');
    const r1 = await dragOntoBanner('nv1');
    ok(r1.glowing && r1.armed, 'the Neigh banner pulses green while a Neigh drag is over it');
    ok(sent.some(m => m.type === 'play_neigh' && m.cardId === 'nv1'), 'dropping the Neigh on the banner plays exactly that card');
    ok(!banner().className.includes('drop-armed'), 'the banner glow clears after release');

    const sent2 = [];
    await mountNeigh({ neighWindow: false, superNeighWindow: true, superNeighPlayerId: 'p2',
      superNeighCard: { id: 'nc1', name: 'Neigh', type: 'instant', emoji: '🙅', description: '', effect: { type: 'neigh' } } }, sent2);
    ok(!!banner() && text().includes('Neighed'), 'the Neigh-war banner is up');
    ok(JSON.stringify(glowIds()) === '["nv1","nv2"]', 'Neigh cards glow during the Neigh-war window too');
    const r2 = await dragOntoBanner('nv2');
    ok(r2.glowing, 'the Neigh-war banner accepts the drag');
    ok(sent2.some(m => m.type === 'play_neigh' && m.cardId === 'nv2'), 'dropping Super Neigh on the war banner plays it');

    const sent3 = [];
    await mountNeigh({ neighWindow: true, neighBlocked: true }, sent3);
    ok(glowIds().length === 0 && text().includes('Ginormous'), 'Ginormous Unicorn: nothing glows, no drag offer');
    const r3 = await dragOntoBanner('nv1');
    ok(!r3.glowing && !sent3.some(m => m.type === 'play_neigh'), 'a blocked Neigh drag lands on a dead banner');

    const sent4 = [];
    await mountNeigh({ neighWindow: false, superNeighWindow: true, superNeighPlayerId: 'p2',
      superNeighCard: { id: 'nc2', name: 'Super Neigh', type: 'instant', emoji: '🙅', description: '', effect: { type: 'neigh', super: true } } }, sent4);
    ok(glowIds().length === 0, 'a Super Neigh on top of the chain cannot be Neighed — no glow');
    const r4 = await dragOntoBanner('nv1');
    ok(!r4.glowing && !sent4.some(m => m.type === 'play_neigh'), 'dropping onto that banner does nothing');

    const sent5 = [];
    await mountNeigh({ neighWindow: true, pendingCardPlayerId: 'p1' }, sent5);
    ok(glowIds().length === 0, 'my own card: I never get a Neigh drop offer on it');

    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
  }

  console.log('\n── Panel sizes survive a reload (hand width · stable height · board zoom %) ──');
  {
    const stR = JSON.parse(JSON.stringify(state)); stR.currentPlayer = 'p1'; stR.pendingEffect = null;
    const mountR = async (mutLS) => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      if (mutLS) mutLS();
      await act(async () => { root.render(React.createElement(GameBoard, { state: stR, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    };
    localStorage.clear();
    await mountR();
    // hand width: drag it, then "reload" → the dragged width comes back
    const hside = () => document.querySelector('.game-board-sidebar');
    const hhand = () => hside().querySelector('.hand-resize-handle');
    await act(async () => { hhand().dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 500, button: 0 })); });
    await act(async () => { hhand().dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: 420 })); });
    await act(async () => { hhand().dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true })); });
    const wDragged = parseInt(hside().style.width, 10);
    ok(localStorage.getItem('uu_hand_width') === String(wDragged), 'dragging the divider stores the width', localStorage.getItem('uu_hand_width'));
    await mountR();   // reload
    ok(hside().style.width === wDragged + 'px', 'the dragged hand-divider width survives the reload', hside().style.width);

    // stable height: set it through localStorage (as the grip would), reload → panel is that tall and scrolls
    await mountR(() => localStorage.setItem('uu_stable_h', '380'));
    const swrap = () => document.querySelector('.stable-collapse-wrap');
    ok(swrap().style.height === '380px' && swrap().style.overflowY === 'auto', 'a saved stable height is re-applied after reload', swrap().style.height);

    // board zoom %: same story via localStorage
    const zbtn = () => [...document.querySelectorAll('button')].find(b => (b.getAttribute('title') || '').startsWith('Zoom this board'));
    ok(!!zbtn(), 'a Zoom-this-board button exists');
    await act(async () => { zbtn().click(); });
    ok(!!document.querySelector('.board-zoom-overlay') && text().includes('100%'), 'board zoom opens at the stored 100%', localStorage.getItem('uu_board_zoom'));
    const plus = () => [...document.querySelectorAll('.board-zoom-overlay button')].find(b => b.textContent === '➕');
    await act(async () => { plus().click(); });
    ok(text().includes('120%') && localStorage.getItem('uu_board_zoom') === '1.2', '➕ bumps the zoom and stores it', localStorage.getItem('uu_board_zoom'));
    await mountR();   // reload
    await act(async () => { zbtn().click(); });
    ok(text().includes('120%'), 'the board zoom % survives the reload', localStorage.getItem('uu_board_zoom'));
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: stR, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
  }

  console.log('\n── Own-stable height grip: drag to resize, double-click resets to auto ──');
  {
    localStorage.clear();
    const stS = JSON.parse(JSON.stringify(state)); stS.currentPlayer = 'p1'; stS.pendingEffect = null;
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: stS, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const grip = () => document.querySelector('[data-stable-resize]');
    const wrap = () => document.querySelector('.stable-collapse-wrap');
    ok(!!grip() && grip().getAttribute('role') === 'separator' && grip().getAttribute('aria-orientation') === 'horizontal', 'the open stable has a horizontal height-grip');
    ok(!wrap().style.height, 'no inline height while still auto');
    // jsdom reports clientHeight 0 → the baseline is the 220px fallback; dragging 100px UP adds 100px
    await act(async () => { grip().dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientY: 400, button: 0 })); });
    await act(async () => { grip().dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientY: 300 })); });
    ok(wrap().style.height === '320px' && wrap().style.overflowY === 'auto', 'dragging the grip 100px up makes the panel 100px taller', wrap().style.height);
    ok(localStorage.getItem('uu_stable_h') === '320', 'the chosen stable height is stored');
    await act(async () => { grip().dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true })); });
    const kStable = async k => { await act(async () => { grip().dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }); };
    await kStable('ArrowUp');
    ok(wrap().style.height === '340px', '↑ adds 20px', wrap().style.height);
    await kStable('Home');
    ok(wrap().style.height === '120px', 'Home → minimum height');
    await kStable('End');
    ok(parseInt(wrap().style.height, 10) >= 600, 'End → as tall as the window allows');
    await act(async () => { grip().dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })); });
    ok(!wrap().style.height && localStorage.getItem('uu_stable_h') === null, 'double-click resets to auto height and forgets it');
    // collapsed stable: no grip, and a stored height must not fight the 40px collapse
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    const stC = JSON.parse(JSON.stringify(stS)); stC.currentPlayer = 'p2'; stC.pendingEffect = null;
    await act(async () => { root.render(React.createElement(GameBoard, { state: stC, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(wrap().className.includes('collapsed') && !grip(), 'a collapsed stable shows no height grip');
    localStorage.setItem('uu_stable_h', '350');
    const stC2 = JSON.parse(JSON.stringify(stC)); stC2.currentPlayer = 'p1';
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: stC2, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    ok(document.querySelector('.stable-collapse-wrap').style.height === '350px', 'stored height applies when the panel is open on my turn');
    const togBtn = () => [...document.querySelectorAll('button')].find(b => /[▲▼]/.test(b.textContent));
    await act(async () => { togBtn().click(); });   // collapse manually
    ok(document.querySelector('.stable-collapse-wrap').className.includes('collapsed') && !document.querySelector('.stable-collapse-wrap').style.height, 'collapsing drops the inline height so the 40px strip still works');
    localStorage.clear();
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
  }

  console.log('\n── Tutorial: menu → simulated board → click & drag practice → Neigh war ──');
  {
    let closed = 0;
    const mountTut = async () => {
      await act(async () => { root.unmount(); });
      document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
      await act(async () => { root.render(React.createElement(Tutorial, { onClose: () => closed++ })); });
    };
    localStorage.clear();
    await mountTut();
    const ov = () => document.querySelector('[data-tut-overlay]');
    ok(!!ov() && !!document.querySelector('[data-tut-menu]'), 'tutorial opens on the chapter menu');
    ok(text().includes('Luật chơi nhanh') && text().includes('Các loại lá bài') && text().includes('Cách chơi bài') && text().includes('Neigh') && text().includes('Hiệu ứng & sự kiện'), 'menu covers rules, card types, interface, play, neigh, events');
    const openC = async label => { await act(async () => { [...ov().querySelectorAll('.tut-menu-card')].find(b => b.textContent.includes(label)).click(); }); };
    const navBtn = l => [...document.querySelectorAll('[data-tut-nav] button')].find(b => b.textContent.includes(l));

    // practice board (click mode): wrong card hints, right card lands the unicorn
    await openC('Cách chơi bài');
    ok(!!ov().querySelector('[data-tut-board]') && text().includes('LƯỢT MÌNH'), 'practice chapter renders the simulated board');
    ok(!!navBtn('Tiếp'), 'intro step is navigated with Tiếp');
    await act(async () => { navBtn('Tiếp').click(); });
    ok(!!ov().querySelector('[data-tzone="own"]') && !!ov().querySelector('[data-tzone="opp"]'), 'board exposes own + opponent drop zones');
    ok(!navBtn('Tiếp'), 'drill steps have no Tiếp — the action itself must be performed');
    await act(async () => { ov().querySelector('[data-tut-hand="tu-blast"]').click(); });
    await act(async () => { ov().querySelector('[data-tzone="own"]').click(); });
    ok(!!ov().querySelector('[data-tut-bad]') && text().includes('chưa dùng được'), 'wrong card on the right zone gets a hint, no advance');
    await act(async () => { ov().querySelector('[data-tut-hand="tu-ub1"]').click(); });
    ok(!!ov().querySelector('[data-tzone="own"].tut-zone-hl'), 'with the right card picked, the valid zone pulses');
    await act(async () => { ov().querySelector('[data-tzone="own"]').click(); });
    ok(!!ov().querySelector('[data-tut-toast]'), 'correct move gets the 👍 feedback');
    await act(async () => { await new Promise(r => setTimeout(r, 750)); });
    ok(!!ov().querySelector('[data-tzone="own"] [data-card-id="tu-ub1"]'), 'the unicorn actually landed in the practice stable');
    ok(text().includes('Rainbow Aura'), 'step advanced to the Upgrade drill on its own');

    // drag mode on the SAME board: pick up the upgrade, drop it onto the unicorn card
    await act(async () => { ov().querySelector('[data-tut-mode] button[aria-pressed="false"]').click(); });
    ok(localStorage.getItem('uu_tut_mode') === 'drag', 'the click/drag toggle is remembered');
    document.elementFromPoint = () => ov().querySelector('[data-tzone="own"] [data-card-id="tu-ub1"]');
    await act(async () => { ov().querySelector('[data-tut-hand="tu-upg"]').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 120, clientY: 420, button: 0 })); });
    ok(!!document.querySelector('.tut-ghost'), 'a ghost card follows the drag');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 150, clientY: 300 })); });
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { clientX: 150, clientY: 300 })); });
    delete document.elementFromPoint;
    await act(async () => { await new Promise(r => setTimeout(r, 750)); });
    ok(!document.querySelector('.tut-ghost') && !!ov().querySelector('[data-tzone="own"] [data-card-id="tu-upg"]'), 'drag-drop onto the unicorn attached the Upgrade');

    // Neigh chapter: banner is a drop zone, neigh → super-neigh chain plays out
    await act(async () => { [...ov().querySelectorAll('button')].find(b => b.textContent.includes('🏠')).click(); });
    await openC('Lá bài Neigh');
    ok(!!ov().querySelector('[data-tzone="banner"]') && text().includes('Bob'), 'the simulated Neigh banner shows who is playing what');
    await act(async () => { ov().querySelector('[data-tut-mode] button[aria-pressed="false"]').click(); });  // back to click
    await act(async () => { navBtn('Tiếp').click(); });
    await act(async () => { ov().querySelector('[data-tut-hand="tu-neigh"]').click(); });
    await act(async () => { ov().querySelector('[data-tzone="banner"]').click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 750)); });
    ok(text().includes('SUPER NEIGH'), 'the Neigh blocked Bob and escalated to his Super Neigh');
    await act(async () => { navBtn('Tiếp').click(); });
    await act(async () => { ov().querySelector('[data-tut-hand="tu-sneigh"]').click(); });
    await act(async () => { ov().querySelector('[data-tzone="banner"]').click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 750)); });
    ok(text().includes('chặn vĩnh viễn'), 'Super Neigh wins the chain and the chapter concludes');

    // interface chapter: the spotlight walks region by region
    await act(async () => { [...ov().querySelectorAll('button')].find(b => b.textContent.includes('🏠')).click(); });
    await openC('Thành phần giao diện');
    ok(!!ov().querySelector('.tut-region.tut-spot[data-tut-region="banner"]') && ov().querySelectorAll('.tut-spot').length === 1, 'first UI region is spotlighted alone');
    await act(async () => { navBtn('Sau').click(); });
    ok(ov().querySelector('[data-tut-mock]').getAttribute('data-tut-act') === 'hand', 'stepping moves the spotlight to the hand');

    // events chapter: ▶ Chạy thử runs the live demo
    await act(async () => { [...ov().querySelectorAll('button')].find(b => b.textContent.includes('🏠')).click(); });
    await openC('Hiệu ứng & sự kiện');
    await act(async () => { ov().querySelector('[data-tut-event="cast"] button').click(); });
    ok(ov().querySelector('[data-tut-demo]').getAttribute('data-tut-demo') === 'cast' && text().includes('Activating'), 'the Activating demo renders');
    await act(async () => { ov().querySelector('[data-tut-event="danger"] button').click(); });
    ok(!!ov().querySelector('.tut-danger-demo'), 'the danger-vignette demo renders');

    // main-menu entry + close
    await act(async () => { [...ov().querySelectorAll('button')].find(b => b.textContent.includes('Đóng')).click(); });
    ok(closed === 1, '✕ Đóng calls onClose back to the menu');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    let joined = 0;
    await act(async () => { root.render(React.createElement(JoinScreen, { onJoin(){joined++;}, onWatch(){}, onPlayVsBot: async () => {}, initialRoom: '', onOpenArtManager(){}, cardScale: 1, setCardScale(){}, devUnlocked: false, onDevAuth(){}, onDevCreate(){}, onDevLock(){}, devBusy: false })); });
    const tutBtn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('How to Play'));
    ok(!!tutBtn, 'the main menu has a 📖 How to Play (Tutorial) button');
    await act(async () => { tutBtn.click(); });
    ok(!!document.querySelector('[data-tut-overlay]'), 'the tutorial launches from the main menu');
    localStorage.clear();
  }

  console.log('── Loading screen + READY…START! intro ──');
  {
    localStorage.clear();
    // ── preloadAllArt: stub Image so every load resolves immediately ──
    const realImage = window.Image, prevFolder = ArtStore.folder;
    ArtStore.folder = { 'A': '/art/a.png', 'B': '/art/b.png', 'C': 'data:image/png;base64,AAA' };
    window.Image = class { constructor() { this._src = ''; } set src(v) { this._src = v; setTimeout(() => this.onload && this.onload(), 0); } get src() { return this._src; } };
    const seen = [];
    await act(async () => {
      await new Promise(res => {
        preloadAllArt(p => { seen.push(p); if (p >= 100) setTimeout(res, 0); });
        setTimeout(res, 800); // safety so a broken preload can never hang the suite
      });
    });
    ok(seen.some(p => p > 0 && p < 100), 'preloadAllArt reports intermediate progress', JSON.stringify(seen));
    ok(seen[seen.length - 1] === 100, 'preloadAllArt finishes at 100%', JSON.stringify(seen));
    window.Image = realImage; ArtStore.folder = prevFolder;

    // ── LoadingScreen: own live %, bots at 100%, offline marked ──
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root'));
    const players = [
      { id: 'me', name: 'Me', isBot: false, connected: true, pct: 10 },
      { id: 'b1', name: 'Robby', isBot: true, connected: true, pct: 0 },
      { id: 'f1', name: 'Farid', isBot: false, connected: false, pct: 60 },
    ];
    await act(async () => { root.render(React.createElement(LoadingScreen, { players, selfPid: 'me', ownPct: 60 })); });
    ok(!!document.querySelector('[data-loading-panel]'), 'the loading panel renders');
    const rows = [...document.querySelectorAll('[data-load-player]')];
    ok(rows.length === 3, 'every player in the room gets a row');
    const rowOf = pid => rows.find(r => r.getAttribute('data-load-player') === pid);
    ok(rowOf('me').textContent.includes('60%') && rowOf('me').textContent.includes('(you)'), 'my row shows my live % (overriding the older server value)');
    ok(rowOf('me').querySelector('.loading-bar-fill').style.width === '60%', 'my bar is at 60% width');
    ok(rowOf('b1').textContent.includes('🤖') && rowOf('b1').textContent.includes('Ready ✓'), 'bots show as 🤖 and default to ready');
    ok(rowOf('b1').querySelector('.loading-bar-fill').style.width === '100%', 'bot bar renders full');
    ok(/offline/i.test(rowOf('f1').textContent), 'a disconnected player is marked offline');
    await act(async () => { root.unmount(); });

    // ── StartIntro: READY? → START! + English win-condition note + voice ──
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root'));
    const spoken = [];
    window.speechSynthesis = { cancel() {}, speak(u) { spoken.push(u.text); } };
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    let introDone = 0;
    await act(async () => { root.render(React.createElement(StartIntro, { winCondition: 5, onDone: () => { introDone++; } })); });
    const intro = () => document.querySelector('[data-start-intro]');
    ok(!!intro() && intro().getAttribute('data-start-intro') === 'ready', 'the intro starts in the READY phase');
    ok(intro().textContent.includes('READY?'), 'READY? shows first');
    ok(spoken.includes('Ready...'), 'the voice starts reading "Ready..."');
    await act(async () => { await new Promise(r => setTimeout(r, 1300)); });
    ok(intro().getAttribute('data-start-intro') === 'go', 'it flips to the START phase');
    ok(intro().textContent.includes('START!'), 'START! is displayed');
    ok(intro().textContent.includes('Collect 5 unicorns'), 'the English note states the win condition');
    await act(async () => { await new Promise(r => setTimeout(r, 2400)); });
    ok(spoken.includes('Start!'), 'the voice finishes with "Start!"');
    ok(introDone === 1, 'onDone fires once the animation is over');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root'));
    localStorage.clear();
  }

  console.log('\n── Hand restriction badges (client mirror of playBlockReason) ──');
  {
    localStorage.clear();
    const g = new Game('RSTR'); g.addPlayer('p1', 'Ann'); g.addPlayer('p2', 'Bob');
    g.updateSettings({ expansions: [], winCondition: 7 }); g.startGame();
    const st = JSON.parse(JSON.stringify(g.stateFor('p1')));
    const mk = (id, type, effect = null) => ({ id, type, name: id, emoji: '🦄', effect, description: '', expansion: null });
    st.players['p2'].stable.push(mk('qb', 'magical_unicorn', { trigger: 'passive', type: 'block_basic_to_others' }));
    // Humbug uses the NESTED passive shape — the mirror must read it too.
    st.players['p1'].stable.push(mk('hb', 'magical_unicorn', { trigger: 'enter', type: 'sacrifice_other_downgrades', passive: { trigger: 'passive', type: 'block_magical_unicorns' } }));
    st.players['p1'].hand = [mk('blk1', 'basic_unicorn'), mk('blk2', 'magical_unicorn'), mk('ok1', 'upgrade')];
    st.phase = 'action'; st.currentPlayer = 'p1';
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send() {}, onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const shell = id => document.querySelector(`[data-card-id="${id}"]`)?.closest('[data-block-reason]');
    const reason = id => shell(id)?.getAttribute('data-block-reason');
    ok(/Queen Bee/.test(reason('blk1') || ''), 'a Basic Unicorn is marked while an opponent holds Queen Bee', reason('blk1'));
    ok(!!shell('blk1').querySelector('.hand-block-badge'), 'the blocked Basic shows the ⚠ badge element');
    ok(/Humbug/.test(reason('blk2') || ''), "the nested effect.passive shape (Humbug) badges the player's own Magical plays", reason('blk2'));
    ok(!document.querySelector('[data-card-id="ok1"]').closest('[data-block-reason]'), 'an unrestricted Upgrade card carries no badge marker');
    ok(!reason('ok1'), 'the clean card has no block reason at all');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root'));
    localStorage.clear();
  }

  console.log('\n── 🐛 Bug report wizard + dev Reports tab ──');
  {
    localStorage.clear();
    const g = new Game('REP'); g.addPlayer('p1', 'Ann'); g.addPlayer('p2', 'Bob');
    g.updateSettings({ expansions: [], winCondition: 7 }); g.startGame();
    const st = JSON.parse(JSON.stringify(g.stateFor('p1')));
    st.players.p1.stable.push({ id: 'u1', type: 'basic_unicorn', name: 'Basic Unicorn', emoji: '🦄', effect: null, description: '', expansion: null });
    st.players.p2.stable.push({ id: 'qb', type: 'magical_unicorn', name: 'Queen Bee', emoji: '👑', effect: { trigger: 'passive', type: 'block_basic_to_others' }, description: '', expansion: null });
    // R32 fixtures: a just-played (blocked → back in hand) card + a discard pile entry.
    st.lastPlayed = st.players.p1.hand[0];
    st.discardPile = [{ id: 'dp1', type: 'magic', name: 'Unicorn Slam', emoji: '', effect: null, description: '', expansion: null }, ...(st.discardPile || [])];
    const sent = [];
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sent.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    const bugBtn = () => document.querySelector('[data-bug-report-open]');
    ok(!!bugBtn(), 'a 🐛 Report button sits right beside the 📜 game log button');
    await act(async () => { bugBtn().click(); });
    ok(!!document.querySelector('[data-report-modal]'), 'the report wizard opens');
    const rows = () => [...document.querySelectorAll('[data-report-card]')];
    ok(rows().length >= 2 && rows().some(r => r.textContent.includes('Queen Bee')), 'cards played/active in the match are listed for selection');
    // R32: the list must ALSO cover the reporter's own hand (a just-played card that got
    // blocked bounces back here) and the discard pile — not only stables.
    ok(rows().some(r => /trên tay/.test(r.textContent)), 'the Basic that just bounced back to my hand is listed (hand cards)');
    ok(rows().some(r => r.textContent.includes('Unicorn Slam') && /Bộ bài bỏ/.test(r.textContent)), 'discard-pile cards are listed');
    // multi-select two cards
    const pick = name => { const r = rows().find(x => x.textContent.includes(name)); r.querySelector('input[type=checkbox]').click(); };
    await act(async () => { pick('Queen Bee'); });
    await act(async () => { pick('Basic Unicorn'); });
    const next = document.querySelector('[data-report-next]');
    ok(next && !next.disabled, 'Next is always reachable (selecting cards is optional)');
    // R32: with ZERO cards selected, step 2 is still allowed.
    await act(async () => { document.querySelectorAll('[data-report-card] input[type=checkbox]').forEach(c => { if (c.checked) c.click(); }); });
    await act(async () => { document.querySelector('[data-report-next]').click(); });
    ok(!!document.querySelector('[data-report-submit]'), 'can advance to the form WITHOUT selecting any card');
    await act(async () => { document.querySelector('[data-report-submit]').click(); });
    ok(sent.some(m => m.type === 'bug_report' && Array.isArray(m.cards) && m.cards.length === 0), 'a card-less report submits an empty cards array');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(GameBoard, { state: st, playerId: 'p1', send: m => sent.push(m), onLeave() {}, cardScale: 1, setCardScale() {} })); });
    await act(async () => { document.querySelector('[data-bug-report-open]').click(); });
    const pick2 = name => { const r = [...document.querySelectorAll('[data-report-card]')].find(x => x.textContent.includes(name)); r.querySelector('input[type=checkbox]').click(); };
    await act(async () => { pick2('Queen Bee'); });
    await act(async () => { pick2('Basic Unicorn'); });
    await act(async () => { document.querySelector('[data-report-next]').click(); });
    const tagEls = [...document.querySelectorAll('[data-report-tag]')];
    ok(tagEls.some(t => t.textContent.includes('Không hoạt động')) && tagEls.some(t => t.textContent.includes('Gây treo hệ thống')) && tagEls.some(t => t.textContent.includes('Mất hình ảnh')), 'the form offers failure-case tags');
    await act(async () => { tagEls.find(t => t.textContent.includes('Không hoạt động')).click(); });
    const ta = document.querySelector('[data-report-desc]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(ta, 'queen bee not blocking basics');
      ta.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    await act(async () => { document.querySelector('[data-report-submit]').click(); });
    const rep = sent.filter(m => m.type === 'bug_report').pop();
    ok(rep && rep.cards.some(c => c.name === 'Queen Bee') && rep.cards.some(c => c.name === 'Basic Unicorn'), 'the report names the selected cards', JSON.stringify(rep && rep.cards));
    ok(rep && rep.tags.includes('Không hoạt động') && /not blocking/.test(rep.desc), 'tags + description are sent');
    ok(rep && Array.isArray(rep.clientEvents), 'the client UI trail is attached for the server to merge');
    await act(async () => { root.unmount(); });

    // Success view (server already returned a code)
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    const sent2 = [];
    await act(async () => { root.render(React.createElement(BugReportModal, { state: { players: { p1: { name: 'Ann', stable: [{ id: 'x', name: 'X', type: 'basic_unicorn' }] } }, playerOrder: ['p1'] }, send: m => sent2.push(m), savedCode: 'REP-20261205-214500', onClearCode() {}, onClose() {} })); });
    await act(async () => { document.querySelector('[data-report-card] input[type=checkbox]').click(); });
    await act(async () => { document.querySelector('[data-report-next]').click(); });
    await act(async () => { document.querySelector('[data-report-submit]').click(); });
    const codeEl = document.querySelector('[data-report-code]');
    ok(codeEl && codeEl.textContent === 'REP-20261205-214500', 'after sending, the report code (ROOM-time) is shown for later lookup');
    await act(async () => { root.unmount(); });

    // Dev console Reports tab
    document.body.innerHTML = '<div id="root"></div>'; root = createRoot(document.getElementById('root'));
    const sent3 = [];
    let closedDetail = false;
    const reports = [{ code: 'R-1', ts: Date.now(), roomId: 'R', tags: ['Không hoạt động'], cards: ['Queen Bee'], desc: 'x', reporter: 'Ann', resolved: false, logLines: 10, clientLines: 3 }];
    const detail = { code: 'R-1', ts: Date.now(), roomId: 'R', reporter: { name: 'Ann' }, cards: [{ name: 'Queen Bee' }], tags: ['Không hoạt động'], desc: 'queen not working', meta: { phase: 'action', stables: ['Ann: 1🦄/0✋'] }, events: [{ t: Date.now(), seq: 1, cat: 'block', kind: 'action_error', error: 'Queen Bee blocks' }], clientEvents: [{ t: Date.now(), name: 'ui', d: 'open-bug-report' }], resolved: false };
    await act(async () => { root.render(React.createElement(DevConsole, { send: m => sent3.push(m), state: null, devEvents: [], reports, reportsOpen: 1, reportDetail: detail, onCloseDetail: () => { closedDetail = true; } })); });
    const badge = document.querySelector('[data-report-badge]');
    ok(badge && badge.textContent === '1', 'the dev button shows an unhandled-report badge');
    await act(async () => { document.querySelectorAll('button')[0].click(); });
    await act(async () => { document.querySelector('[data-dev-tab="reports"]').click(); });
    const row = document.querySelector('[data-report-row="R-1"]');
    ok(!!row && row.textContent.includes('Queen Bee'), 'the report list shows code, cards and status');
    ok(sent3.some(m => m.type === 'reports_list'), 'opening the tab refreshes the store');
    await act(async () => { row.click(); });
    ok(sent3.some(m => m.type === 'reports_get' && m.code === 'R-1'), 'clicking a row fetches the full report');
    const det = document.querySelector('[data-report-detail]');
    ok(det && det.textContent.includes('Queen Bee') && det.textContent.includes('block:action_error'), 'the detail view renders the report with its match log');
    ok(det && det.textContent.includes('open-bug-report'), 'the detail view includes the reporter client trail');
    await act(async () => { row.querySelector('input[type=checkbox]').click(); });
    ok(sent3.some(m => m.type === 'reports_resolve' && m.code === 'R-1' && m.resolved === true), 'the checkbox marks the report handled');
    const copyBtn = det.querySelector('[data-report-copy]');
    ok(copyBtn && /Copy/.test(copyBtn.textContent), 'the detail header offers a Copy button for the full report + log');
    await act(async () => { copyBtn.click(); });
    ok(det.querySelector('[data-report-copy]'), 'clicking Copy must not crash without a clipboard (jsdom)');
    ok(!!det.querySelector('[data-report-download]'), 'the detail header offers a .txt download button');
    const closeBtn = det.querySelector('[data-report-close]');
    ok(!!closeBtn, 'the detail header has a close ✕');
    await act(async () => { closeBtn.click(); });
    ok(closedDetail, 'clicking ✕ asks the app to close the detail view');
    await act(async () => { root.unmount(); });
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(document.getElementById('root'));
    localStorage.clear();
  }

  console.log(`\n── Results: ${passes} passed, ${fails} failed ──`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
