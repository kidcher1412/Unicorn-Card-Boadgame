// Scratch harness: simulate every batch-2 alternate-base-deck card through its
// trigger + pending-resolution flow, in both "accept" and "skip" branches.
const { Game } = require('./game');
const warns = [];
const _w = console.warn; console.warn = (...a) => { warns.push(a.join(' ')); };

function mk() {
  const g = new Game('x' + Math.random());
  g.addPlayer('p1','P1'); g.addPlayer('p2','P2'); g.addPlayer('p3','P3');
  g.updateSettings({ baseDecks:['control','chaos','nsfw_base'], expansions:[], winCondition:7, debugMode:false, localMode:true });
  g.startGame();
  return g;
}
function take(g, name) {
  let c = null;
  for (const p of g.playerOrder) { const i=g.players[p].hand.findIndex(x=>x.name.toLowerCase()===name); if(i!==-1){c=g.players[p].hand.splice(i,1)[0];break;} }
  if (!c) { const i=g.deck.findIndex(x=>x.name.toLowerCase()===name); if(i!==-1)c=g.deck.splice(i,1)[0]; }
  if (!c) throw new Error('card not found: '+name);
  return c;
}
function putInStable(g,pid,card){ pid; card; g.players[pid].stable.push(card); }

function resolveStep(g, eff, mode) {
  const pid = eff.playerId, player = g.players[pid];
  const others = g.playerOrder.filter(p=>p!==pid);
  const oppWithStable = others.find(p=>g.players[p].stable.length>0) || others[0];
  let sel = [], extra = {};
  if (mode==='skip') extra.skip = true;
  if (['choose_opponent_pull_random','black_market','force_opponent_discard','pull_random_skip_draw'].includes(eff.type)
      || (['look_and_take'].includes(eff.type) && !eff.targetPlayerId) ) extra.targetPlayerId = oppWithStable;
  if (eff.type==='choose_destroy'||eff.type==='choose_steal'||eff.type==='choose_return'){
    const tp = eff.onlyPlayerId || (eff.playerId!==pid?pid:oppWithStable);
    const victim = eff.type==='choose_steal'||eff.type==='choose_destroy' ? others.find(p=>g.players[p].stable.some(c=>['basic_unicorn','magical_unicorn','baby_unicorn','upgrade','downgrade'].includes(c.type))) : others[0];
    const card = victim && g.players[victim].stable.find(c=>c.id===(eff.targetCardId||'') ) ;
    extra.targetPlayerId = victim || oppWithStable;
    const tcard = (g.players[extra.targetPlayerId]?.stable||[]).find(c=>card?c.id===card.id:true);
    if (tcard) extra.targetCardId = tcard.id;
  }
  if (eff.type==='lady_justice') { const sizes=g.playerOrder.map(p=>({p,n:g.players[p].stable.length})); const mx=sizes.reduce((a,b)=>b.n>a.n?b:a); const c0=g.players[mx.p].stable[0]; if(c0){extra.targetPlayerId=mx.p;extra.targetCardId=c0.id;} }
  if (eff.type==='move_own_unicorn_to_opponent') { const u=player.stable[0]; if(u)sel=[u.id]; extra.targetPlayerId=others[0]; }
  if (eff.type==='move_upgrade_or_downgrade_between_stables') { if(!extra.targetPlayerId){} }
  if (eff.options) sel = [eff.options[0].id];
  if (eff.type==='nine_tailed'||eff.type==='sacrifice_two_cards') sel = player.stable.slice(0,2).map(c=>c.id);
  if (eff.type==='sacrifice_baby_search_unicorn') { const b=player.stable.find(c=>c.type==='baby_unicorn'); if(b)sel=[b.id]; }
  if (['sacrifice_basic_pull_all','return_own_unicorn_hand','sacrifice_unicorn','sacrifice_any','sacrifice_magical_search_basic','sacrifice_unicorn_draw_three'].includes(eff.type)) {
    const want = eff.type==='sacrifice_basic_pull_all' ? 'basic_unicorn' : eff.type==='sacrifice_magical_search_basic' ? 'magical_unicorn' : null;
    const u = (want ? player.stable.find(c=>c.type===want) : null) || player.stable.find(c=>['basic_unicorn','magical_unicorn','baby_unicorn'].includes(c.type)) || player.stable[0];
    if (u) sel=[u.id];
  }
  if (eff.type==='greener_pastures') sel = player.hand.slice(0,3).map(c=>c.id);
  if (eff.type==='black_market') sel = (eff.revealedHand||[]).slice(0,2).map(c=>c.id);
  if (eff.type==='beginning_optional_choices') sel = (eff.cards||[]).map(c=>c.cardId||c.id).slice(0,1);
  if (eff.type==='discard_choice'||eff.type==='discard'||eff.type==='target_discard'||eff.type==='end_discard') sel = player.hand.slice(0,eff.amount||1).map(c=>c.id);
  return g.resolvePendingEffect(pid, sel, extra);
}

function drain(g, label, out) {
  let guard = 0;
  while ((g.pendingEffect || g.pendingEffectQueue.length) && guard++ < 80) {
    if (!g.pendingEffect) { g.pendingEffect = g.pendingEffectQueue.shift(); continue; }
    const eff = g.pendingEffect;
    const mode = guard % 2 ? 'use' : 'skip';
    let r;
    try { r = resolveStep(g, eff, mode); } catch (e) { out.push(`${label}: EXCEPTION resolving ${eff.type}: ${e.message}`); g.pendingEffect=null; break; }
    if (r && r.error) {
      // retry once forcing a valid-ish pick, else force close
      try { r = resolveStep(g, eff, 'use'); } catch(e){ r={error:'exc '+e.message}; }
      if (r && r.error) { out.push(`${label}: ${eff.type} stuck: ${r.error}`); g.pendingEffect = null; }
    }
    if (g.winner) { g.winner=null; } // let drain continue for the test
  }
}

const scenarios = [
  ['game master unicorn','enter', (g)=>{ const c=take(g,'game master unicorn'); const other=g.players[g.playerOrder[1]]; other.hand.push({id:'tmp1',name:'X',type:'magic',effect:null}); g._enterTrigger(c,'p0' in g.players?'p1':g.playerOrder[0]); }],
];

const results = [];
function run(name, fn) {
  try { const g=mk(); const errs=[]; fn(g,errs); drainAll(g,name,errs); results.push([name, errs.length? 'ISSUES: '+errs.join('; ') : 'ok']); }
  catch(e){ results.push([name,'EXCEPTION: '+e.message]); }
}
function drainAll(g,name,errs){
  // accept pass then skip pass handled inside drain loop
  let guard=0;
  while ((g.pendingEffect||g.pendingEffectQueue.length)&&guard++<80){
    if(!g.pendingEffect){ g.pendingEffect=g.pendingEffectQueue.shift(); continue; }
    const eff=g.pendingEffect;
    let r;
    try{ r=resolveStep(g,eff,guard%3===0?'skip':'use'); }catch(e){ errs.push(`${eff.type}: EXCEPTION ${e.message}`); g.pendingEffect=null; break; }
    if(r&&r.error){ try{r=resolveStep(g,eff,'skip');}catch(e){r={error:'exc'};} }
    if(r&&r.error){ errs.push(`${eff.type}: ${r.error}`); g.pendingEffect=null; }
    if(g.winner){ g.winner=null; g.phase='action'; }
  }
}

// ── enter-trigger cards ────────────────────────────────────────────────────
function enterScenario(name, prep) {
  return (g,errs)=>{
    const c=take(g,name); const pid=g.playerOrder[0];
    if (prep) prep(g,pid);
    g.players[pid].stable.push(c);
    g._enterTrigger(c,pid,undefined,undefined);
  };
}
run('game master unicorn', enterScenario('game master unicorn',(g,pid)=>{ g.players[g.playerOrder[1]].hand.push({id:'z1',name:' filler',type:'magic',effect:null}); g.players[pid].hand.push({id:'z2',name:'filler2',type:'magic',effect:null}); }));
run('nine-tailed foxicorn', (g,errs)=>{
  const pid=g.playerOrder[0];
  const c=take(g,'nine-tailed foxicorn'); g.players[pid].stable.push(c);
  g._enterTrigger(c,pid,undefined,undefined);
  // then leave: sacrifice it → search_unicorn_on_leave
  g._sacrificeCard(pid,c.id);
});
run('time-shifting unicorn', (g,errs)=>{
  const pid=g.playerOrder[0];
  const c=take(g,'time-shifting unicorn'); g.players[pid].stable.push(c);
  g._enterTrigger(c,pid,undefined,undefined);
  g._queueBeginningEffect(c,pid);
});
run('fortune teller unicorn', enterScenario('fortune teller unicorn'));
run('lady justice unicorn', enterScenario('lady justice unicorn',(g,pid)=>{ g.players[g.playerOrder[1]].stable.push({id:'lj1',name:'Fodder',type:'basic_unicorn',effect:null}); }));
run('spy unicorn', enterScenario('spy unicorn'));
run('entitled unicorn', enterScenario('entitled unicorn',(g,pid)=>{ const o=g.players[g.playerOrder[1]]; if(!o.hand.some(c=>c.type==='basic_unicorn')) o.hand.push({id:'eu1',name:'Basic Filler',type:'basic_unicorn',effect:null}); }));
run('officer hornie', enterScenario('officer hornie',(g,pid)=>{ const o=g.players[g.playerOrder[1]]; if(!o.hand.some(c=>c.type==='basic_unicorn')) o.hand.push({id:'oh1',name:'Basic Filler',type:'basic_unicorn',effect:null}); }));
run('peeping narwhal', enterScenario('peeping narwhal'));

// ── beginning-trigger cards ───────────────────────────────────────────────
function beginScenario(name, prep) {
  return (g,errs)=>{
    const pid=g.playerOrder[0];
    const c=take(g,name); g.players[pid].stable.push(c);
    if (prep) prep(g,pid,c);
    g._queueBeginningEffect(c,pid);
  };
}
run('nymphicorn', beginScenario('nymphicorn',(g,pid)=>{ for(const p of g.playerOrder) if(p!==pid&&!g.players[p].stable.some(c=>c.type==='magical_unicorn')) g.players[p].stable.push({id:'nm'+p,type:'basic_unicorn',name:'NonMagical',effect:null}); }));
run('sacrificial lambicorn', beginScenario('sacrificial lambicorn'));
run('foresight', beginScenario('foresight'));
run('double agent unicorn', beginScenario('double agent unicorn',(g,pid)=>{ g.players[pid].stable.push({id:'da1',name:'Basic Fodder',type:'basic_unicorn',effect:null}); }));
run('greener pastures', beginScenario('greener pastures',(g,pid)=>{ g.players[pid].stable.push({id:'gp1',name:'Basic Fodder',type:'basic_unicorn',effect:null}); }));
run('sniper unicorn', beginScenario('sniper unicorn',(g,pid)=>{ g.players[g.playerOrder[1]].stable.push({id:'su1',name:'Up Fodder',type:'upgrade',effect:null}); }));
run('unicorn flatulence', (g,errs)=>{
  const pid=g.playerOrder[0];
  const c=take(g,'unicorn flatulence'); const u=take(g,'weeniecorn');
  g.players[pid].stable = g.players[pid].stable.filter(x=>x.id===c.id||x.id===u.id||!['baby_unicorn','basic_unicorn','magical_unicorn'].includes(x.type)); // clear starting unicorns too
  g.players[pid].stable.push(c,u);
  g._queueBeginningEffect(c,pid);
  if (g.pendingEffect?.type!=='return_own_unicorn_hand' && !g.pendingEffectQueue.some(p=>p.type==='return_own_unicorn_hand')) errs.push('FAIL: beginning pending not queued');
  else {
    drainAll(g,'flatulence-resolve',errs);
    if (g.players[pid].stable.some(x=>x.id===c.id)) errs.push('FAIL: flatulence NOT self-sacrificed (stable: '+g.players[pid].stable.map(x=>x.name)+')');
    else if (!g.players[pid].hand.some(x=>x.id===u.id)) errs.push('FAIL: weeniecorn not returned to hand');
  }
});
run('game master beginning', beginScenario('game master unicorn'));
run('traffic director', beginScenario('traffic director unicorn',(g,pid)=>{ g.players[g.playerOrder[1]].stable.push({id:'td1',name:'Up Fodder',type:'upgrade',effect:null}); }));

// ── magic cards ───────────────────────────────────────────────────────────
function magicScenario(name, prep) {
  return (g,errs)=>{
    const pid=g.playerOrder[0], tpid=g.playerOrder[1];
    const c=take(g,name);
    if (prep) prep(g,pid,tpid);
    g._executeMagic(pid,c,tpid,undefined);
  };
}
run('grow up', magicScenario('grow up',(g,pid)=>{ g.players[pid].stable.push({id:'gu1',name:'Baby Fodder',type:'baby_unicorn',effect:null}); }));
run('unicorn black market', magicScenario('unicorn black market'));
run('unicorns forever', magicScenario('unicorns forever',(g)=>{ g.discard.push({id:'uf1',name:'Dusty',type:'magic',effect:null}); }));

// ── passive / hook cards ──────────────────────────────────────────────────
run('glass half full', (g,errs)=>{
  const pid=g.playerOrder[0];
  const c=take(g,'glass half full'); g.players[pid].stable.push(c);
  g._onDowngradeEntered(pid,{id:'ghf-dn',name:'Some Downgrade',type:'downgrade',effect:null});
});
run('imaginary friendicorn', (g,errs)=>{
  const pid=g.playerOrder[0];
  const c=take(g,'imaginary friendicorn'); g.players[pid].stable.push(c);
  for(let i=0;i<5;i++) g.players[pid].stable.push({id:'if'+i,name:'B'+i,type:'basic_unicorn',effect:null});
  g.players[pid].stable.push({id:'ifb',name:'Baby',type:'baby_unicorn',effect:null});
  if (g._checkWin()!==pid) errs.push('FAIL: expected win at 5 unicorns + baby (need_one_fewer)');
});
run('eunuchorn', (g,errs)=>{
  const pid=g.playerOrder[0];
  const c=take(g,'eunuchorn'); g.players[pid].stable.push(c);
  const nurseryBefore=g.nursery.length;
  g._placeCard(g.playerOrder[1],{id:'eu-baby',name:'Some Baby',type:'baby_unicorn',effect:null},null,null);
  if (g.nursery.length!==nurseryBefore+1) errs.push('FAIL: baby did not go to nursery');
});

for (const [n,r] of results) console.log((r==='ok'?'✅':'⚠️ '), n.padEnd(30), r);
console.log('\nwarnings:', warns.filter(w=>/unhandled|Failed/.test(w)).length ? warns.filter(w=>/unhandled|Failed/.test(w)) : 'none');
