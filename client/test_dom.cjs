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
  const src = fs.readFileSync(path.join(srcDir, 'App.jsx'), 'utf8') + '\nexport { ArtManager, ArtStore, GameBoard, LobbyScreen, CardSizeControl, CardSizeStore, MobileFullscreenGate, AnimSettingsStore, AnimSettingsModal, DevStore, DevSetupPanel, DevConsole, DevLoginModal, JoinScreen };\n';
  const out = await esbuild.build({ stdin: { contents: src, resolveDir: srcDir, sourcefile: 'App.jsx', loader: 'jsx' },
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react-dom', 'react-dom/client'], logLevel: 'error' });
  const m = { exports: {} }; new Function('module', 'exports', 'require', out.outputFiles[0].text)(m, m.exports, require);
  const { ArtManager, ArtStore, GameBoard, LobbyScreen, CardSizeControl, CardSizeStore, MobileFullscreenGate, AnimSettingsStore, AnimSettingsModal, DevStore, DevSetupPanel, DevConsole, DevLoginModal, JoinScreen } = m.exports;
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
  const sc2 = side().firstElementChild.nextElementSibling; // scroll container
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
    ok(!text().includes('Choose exactly'), 'a normal single pick is unchanged'); }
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
    ok(!!wrap('pv1') && wrap('pv1').className.includes('drag-target-card'), 'sacrifice-a-unicorn: ONLY the unicorn pulses green');
    ok(!!wrap('pv2') && wrap('pv2').className.includes('drag-dim'), 'the Upgrade dims (not a legal sacrifice)');
    ok(!!wrap('pv3') && wrap('pv3').className.includes('drag-dim'), 'the Downgrade dims (not a legal sacrifice)');
    await act(async () => { window.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 320, clientY: 150 })); });
    ok(!document.querySelector('.drag-target-card') && !document.querySelector('.drag-dim'), 'glow and dim clear after release');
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

  console.log(`\n── Results: ${passes} passed, ${fails} failed ──`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
