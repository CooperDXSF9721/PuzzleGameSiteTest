const $=s=>document.querySelector(s), stage=$('#stage');
let timer=null;
const ROUNDS=5;

/* ---------- Supabase Config ---------- */
const SB_URL='https://rdvjuwqjwtkscmfawemj.supabase.co';
const SB_KEY='sb_publishable_SEwQrnuv_yMlJAR4LKsu8g_MvsG3FIX';
const sbReady=()=>SB_URL.startsWith('https://')&&!SB_KEY.startsWith('PASTE_');

/* ---------- Seeded RNG & Game Registry ---------- */
function hashSeed(str){
  let h=2166136261>>>0;
  for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619)}
  return h>>>0;
}
function makeRng(str){
  let s=hashSeed(String(str))||1;
  return function(){
    s=(s+0x6D2B79F5)|0;
    let t=Math.imul(s^(s>>>15),1|s);
    t=(t+Math.imul(t^(t>>>7),61|t))^t;
    return((t^(t>>>14))>>>0)/4294967296;
  };
}
let rng=Math.random;
const rnd=(a,b)=>a+rng()*(b-a);

const GAME_META={
  color:   {name:'Color Match',     unit:'pts',   max:500,  higherIsBetter:true},
  size:    {name:'Size Match',      unit:'pts',   max:500,  higherIsBetter:true},
  memory:  {name:'Pattern Memory',  unit:'pts',   max:null, higherIsBetter:true},
  count:   {name:'Quick Count',     unit:'pts',   max:null, higherIsBetter:true},
  sequence:{name:'Sequence Memory', unit:'steps', max:null, higherIsBetter:true},
  match:   {name:'Memory Match',    unit:'moves', max:null, higherIsBetter:false},
  lock:    {name:'Lock Pick',       unit:'hits',  max:null, higherIsBetter:true}
};
const GAME_IDS=Object.keys(GAME_META);
let activeMatch=null;
let dropKey=null, livePoll=null, liveClock=null;

function clearAllTimers(){
  clearInterval(timer);
  clearInterval(livePoll); livePoll=null;
  clearInterval(liveClock); liveClock=null;
  if(lockKey){document.removeEventListener('keydown',lockKey);lockKey=null}
  if(dropKey){document.removeEventListener('keydown',dropKey);dropKey=null}
}

function best(key,val){try{const k='pgs-'+key;const b=Math.max(+localStorage.getItem(k)||0,val);localStorage.setItem(k,b);return b}catch(e){return val}}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function compareGameScore(id,a,b){if(a===b)return 'tie';return GAME_META[id].higherIsBetter?(a>b?'a':'b'):(a<b?'a':'b')}
function fmtScore(id,v){if(v==null)return '—';const m=GAME_META[id];return m.max?`${v} / ${m.max} ${m.unit}`:`${v} ${m.unit}`}
function scoreMatch(gameIds,scoresA,scoresB){
  let ptsA=0,ptsB=0;
  const rows=gameIds.map(id=>{
    const a=scoresA[id],b=scoresB[id],w=compareGameScore(id,a,b);
    if(w==='a')ptsA+=1;else if(w==='b')ptsB+=1;else{ptsA+=0.5;ptsB+=0.5}
    return{id,a,b,w};
  });
  return{rows,ptsA,ptsB,winner:ptsA>ptsB?'a':ptsB>ptsA?'b':'tie'};
}

/* ---------- Supabase HTTP Client ---------- */
const SB_SESS_KEY='pgs-sb-session';
function getSess(){try{return JSON.parse(localStorage.getItem(SB_SESS_KEY)||'null')}catch(e){return null}}
function setSess(s){try{if(s)localStorage.setItem(SB_SESS_KEY,JSON.stringify(s));else localStorage.removeItem(SB_SESS_KEY)}catch(e){}}
const cleanUser=u=>String(u||'').trim().toLowerCase().replace(/[^a-z0-9_]/g,'').slice(0,20);
const userEmail=u=>`${cleanUser(u)}@puzzlegame.example`;

async function sbAuth(path,body){
  const r=await fetch(`${SB_URL}/auth/v1/${path}`,{
    method:'POST',
    headers:{'apikey':SB_KEY,'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.msg||d.error_description||d.error||'Auth failed');
  if(d.access_token)setSess({access_token:d.access_token,refresh_token:d.refresh_token});
  return d;
}
async function refreshSess(){
  const s=getSess();
  if(!s||!s.refresh_token){setSess(null);return null}
  try{return await sbAuth('token?grant_type=refresh_token',{refresh_token:s.refresh_token})}
  catch(e){setSess(null);return null}
}
async function rpc(fn,params={},requireAuth=true){
  if(!sbReady())throw new Error('Supabase keys are not set in game.js yet.');
  let s=getSess();
  if(requireAuth&&(!s||!s.access_token))throw new Error('Please sign in first.');
  const call=tok=>{
    const h={'apikey':SB_KEY,'Content-Type':'application/json'};
    if(tok)h['Authorization']='Bearer '+tok;
    return fetch(`${SB_URL}/rest/v1/rpc/${fn}`,{method:'POST',headers:h,body:JSON.stringify(params)});
  };
  let r=await call(s?.access_token);
  if(r.status===401&&s?.refresh_token){
    const ns=await refreshSess();
    if(ns?.access_token)r=await call(ns.access_token);
  }
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.message||d.hint||d.error||'Server error');
  return d;
}

/* ---------- Match Finish Hook ---------- */
function finishGame(id,score,renderSoloEnd){
  if(lockKey){document.removeEventListener('keydown',lockKey);lockKey=null}
  if(!activeMatch){renderSoloEnd();return}
  activeMatch.scores[id]=score;
  activeMatch.idx++;
  const done=activeMatch.idx>=activeMatch.queue.length;
  const nextName=done?'':GAME_META[activeMatch.queue[activeMatch.idx]].name;
  stage.innerHTML=`<div class="center">
    <p class="muted">${GAME_META[id].name} complete (${activeMatch.idx} of ${activeMatch.queue.length})</p>
    <div class="score">${fmtScore(id,score)}</div>
    <button id="mnext">${done?(activeMatch.type==='sb'?'Submit match':'See match result'):`Next: ${nextName}`}</button>
  </div>`;
  $('#mnext').onclick=done?(activeMatch.type==='sb'?submitSbMatch:showFriendDone):runMatchStep;
}

/* ---------- Router ---------- */
const games={color:colorGame,size:sizeGame,memory:memoryGame,count:countGame,sequence:sequenceGame,match:matchGame,lock:lockGame,drop:dropGame};
function route(){
  clearAllTimers();
  const h=location.hash.slice(1);
  if(h==='versus'){
    $('#menu').hidden=true; $('#game').hidden=false; window.scrollTo(0,0);
    activeMatch=null; rng=Math.random;
    versusHub(); return;
  }
  if(h==='live-drop'){
    $('#menu').hidden=true; $('#game').hidden=false; window.scrollTo(0,0);
    activeMatch=null; rng=Math.random;
    liveDropHub(); return;
  }
  if(h==='admin'){
    $('#menu').hidden=true; $('#game').hidden=false; window.scrollTo(0,0);
    activeMatch=null; rng=Math.random;
    adminScreen(); return;
  }
  if(h==='friend'||h.startsWith('friend=')){
    $('#menu').hidden=true; $('#game').hidden=false; window.scrollTo(0,0);
    activeMatch=null; rng=Math.random;
    friendScreen(h.startsWith('friend=')?decodeMatch(h.slice(7)):null); return;
  }
  activeMatch=null; rng=Math.random;
  const g=games[h];
  $('#menu').hidden=!!g; $('#game').hidden=!g;
  window.scrollTo(0,0);
  if(g)g();
}
addEventListener('hashchange',route);

/* ---------- Menu Injection ---------- */
function initMenuMatchBox(){
  const wrap=$('#menu .wrap');
  if(!wrap||$('#versus-box'))return;
  const box=document.createElement('div');
  box.id='versus-box';
  box.style.cssText='border:1px solid var(--line);border-radius:10px;padding:24px;background:#fff;margin-bottom:16px';
  box.innerHTML=`<h3 style="margin:0 0 6px;font-size:20px">Multiplayer Matches</h3>
    <p class="muted" style="margin:0 0 14px">Play random opponents for tokens, jump into Live Tower Drop, challenge a friend by link, or open Admin.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button id="v-qm" style="margin-top:0">Quick Match</button>
      <button id="v-ld" style="margin-top:0">Live Tower Drop</button>
      <button id="v-fr" class="alt" style="margin-top:0">Challenge a friend</button>
      <button id="v-ad" class="alt" style="margin-top:0">Admin</button>
    </div>`;
  const spacer=wrap.querySelector('.spacer');
  if(spacer)wrap.insertBefore(box,spacer);else wrap.appendChild(box);
  $('#v-qm').onclick=()=>{location.hash='versus'};
  $('#v-ld').onclick=()=>{location.hash='live-drop'};
  $('#v-fr').onclick=()=>{location.hash='friend'};
  $('#v-ad').onclick=()=>{location.hash='admin'};
}

function runMatchStep(){
  const id=activeMatch.queue[activeMatch.idx];
  rng=makeRng(`${activeMatch.seed}:${id}`);
  games[id]();
}

/* ---------- Quick Match (Supabase) ---------- */
async function versusHub(){
  if(!sbReady()){
    stage.innerHTML=`<h1>Quick Match</h1>
      <p class="muted">Paste your Supabase <strong>Project URL</strong> and <strong>anon key</strong> into <code>SB_URL</code> and <code>SB_KEY</code> at the top of <code>game.js</code>.</p>
      <button onclick="location.hash='friend'">Use friend link mode instead</button> <button class="alt" onclick="location.hash=''">All games</button>`;
    return;
  }
  const s=getSess();
  if(!s){renderAuth('versus');return}
  stage.innerHTML=`<h1>Quick Match</h1><p class="muted">Loading your account…</p>`;
  try{
    const me=await rpc('get_me');
    const hist=await rpc('get_my_matches');
    renderQuickMatch(me,hist);
  }catch(e){
    setSess(null);
    renderAuth('versus',e.message);
  }
}

function renderAuth(destHash,errMsg){
  stage.innerHTML=`<h1>Sign in</h1>
    <p class="muted">Solo games never need an account. Sign in with a username and password to play online matches and use tokens (new accounts start with 500 tokens).</p>
    ${errMsg?`<p style="color:#c62828">${esc(errMsg)}</p>`:''}
    <div style="display:grid;gap:10px;max-width:320px;margin:16px 0">
      <input id="a-u" type="text" placeholder="Username (letters, numbers, _)" autocomplete="username" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
      <input id="a-p" type="password" placeholder="Password (min 6 characters)" autocomplete="current-password" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
    </div>
    <p id="a-err" style="color:#c62828;margin:6px 0"></p>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button id="a-in" style="margin-top:0">Sign in</button>
      <button id="a-up" class="alt" style="margin-top:0">Create account</button>
      <button class="alt" style="margin-top:0" onclick="location.hash=''">All games</button>
    </div>`;
  const go=async isUp=>{
    const u=cleanUser($('#a-u').value),p=$('#a-p').value;
    if(u.length<3){$('#a-err').textContent='Username must be at least 3 letters/numbers.';return}
    if(p.length<6){$('#a-err').textContent='Password must be at least 6 characters.';return}
    $('#a-err').textContent='';
    try{
      if(isUp)await sbAuth('signup',{email:userEmail(u),password:p,data:{username:u}});
      else await sbAuth('token?grant_type=password',{email:userEmail(u),password:p});
      if(destHash==='live-drop')liveDropHub();else versusHub();
    }catch(e){$('#a-err').textContent=e.message}
  };
  $('#a-in').onclick=()=>go(false);
  $('#a-up').onclick=()=>go(true);
}

function renderQuickMatch(me,hist){
  const act=me.active_match;
  stage.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
      <h1 style="margin:0">Quick Match</h1>
      <div><strong>${esc(me.username)}</strong> · <strong>${me.tokens} tokens</strong> · <span class="muted">${me.wins}W-${me.losses}L-${me.ties}T</span></div>
    </div>
    ${act?`<div style="border:2px solid var(--ink);border-radius:10px;padding:16px;margin:16px 0;background:var(--soft)">
        <p style="margin:0 0 8px"><strong>Match in progress</strong> (${act.mode==='random1'?'1 random game':'3 random games'} · stake ${act.stake} tokens · going ${act.role==='p2'?'2nd':'1st'})</p>
        <p class="muted" style="margin:0 0 12px">Games: ${act.games.map(g=>GAME_META[g].name).join(', ')}</p>
        <button id="qm-res" style="margin-top:0">Resume match</button>
        <button id="qm-can" class="alt" style="margin-top:0">${act.role==='p1'?'Cancel & refund':'Forfeit match'}</button>
      </div>`:`
      <div style="border:1px solid var(--line);border-radius:10px;padding:18px;margin:16px 0">
        <p class="muted" style="margin:0 0 12px">Pairs you with a random open opponent on the same seed. Each game keeps its own scoring; winning more games wins the pot.</p>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px">
          <div><label for="qm-mode"><strong>Format</strong></label><br>
            <select id="qm-mode" style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;margin-top:4px">
              <option value="random3">Random 3 games</option>
              <option value="random1">Random 1 game</option>
            </select>
          </div>
          <div><label for="qm-stake"><strong>Stake</strong></label><br>
            <select id="qm-stake" style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;margin-top:4px">
              <option value="0">Free (0 tokens)</option>
              <option value="10">10 tokens</option>
              <option value="50" selected>50 tokens</option>
              <option value="100">100 tokens</option>
            </select>
          </div>
        </div>
        <p id="qm-err" style="color:#c62828;margin:4px 0"></p>
        <button id="qm-find" style="margin-top:4px">Find random match</button>
      </div>`}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px">
      <button id="qm-ref" class="alt" style="margin-top:0">Refresh</button>
      <button class="alt" style="margin-top:0" onclick="location.hash='live-drop'">Live Tower Drop</button>
      <button id="qm-ad" class="alt" style="margin-top:0">Admin panel</button>
      <button id="qm-out" class="alt" style="margin-top:0">Sign out</button>
    </div>
    <h3 style="margin:16px 0 8px">Your recent matches</h3>
    ${hist.length?`<div style="display:grid;gap:8px">${hist.map((m,i)=>`
      <div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div>
          <strong>${m.games.map(g=>GAME_META[g].name).join(', ')}</strong> · <span class="muted">Stake ${m.stake}</span><br>
          <span class="muted" style="font-size:13px">${esc(m.p1_username)} vs ${m.p2_username?esc(m.p2_username):'(waiting for opponent)'} · ${statusLabel(m)}</span>
        </div>
        <div style="display:flex;gap:6px">
          ${m.status==='done'&&m.result_summary&&!m.result_summary.forfeit?`<button class="alt h-view" data-i="${i}" style="margin-top:0;padding:6px 12px">Scores</button>`:''}
          ${m.status==='open'&&m.you_are==='p1'?`<button class="alt h-can" data-id="${m.id}" style="margin-top:0;padding:6px 12px">Cancel</button>`:''}
        </div>
      </div>`).join('')}</div>`:`<p class="muted">No matches yet.</p>`}`;

  if(act){
    $('#qm-res').onclick=()=>{
      activeMatch={type:'sb',id:act.id,role:act.role,stake:act.stake,seed:act.seed,queue:act.games,idx:0,scores:{}};
      runMatchStep();
    };
    $('#qm-can').onclick=async()=>{
      if(act.role==='p2'&&!confirm('Forfeit this match to your opponent?'))return;
      try{await rpc('cancel_my_match',{p_match_id:act.id});versusHub()}catch(e){alert(e.message)}
    };
  }else{
    $('#qm-find').onclick=async()=>{
      const btn=$('#qm-find');btn.disabled=true;btn.textContent='Matching…';$('#qm-err').textContent='';
      try{
        const m=await rpc('find_or_create_match',{p_mode:$('#qm-mode').value,p_stake:+$('#qm-stake').value});
        showSbMatchReady(m);
      }catch(e){$('#qm-err').textContent=e.message;btn.disabled=false;btn.textContent='Find random match'}
    };
  }
  $('#qm-ref').onclick=versusHub;
  $('#qm-ad').onclick=()=>{location.hash='admin'};
  $('#qm-out').onclick=()=>{setSess(null);versusHub()};
  stage.querySelectorAll('.h-view').forEach(b=>b.onclick=()=>renderSbSummary(hist[+b.dataset.i]));
  stage.querySelectorAll('.h-can').forEach(b=>b.onclick=async()=>{
    try{await rpc('cancel_my_match',{p_match_id:b.dataset.id});versusHub()}catch(e){alert(e.message)}
  });
}

function showSbMatchReady(m){
  const isSecond=m.role==='p2';
  const opp=m.opponent?`<strong>${esc(m.opponent)}</strong>`:'a waiting opponent';
  stage.innerHTML=`<div class="center">
    <h1>${isSecond?'Match Found!':'New Match Created'}</h1>
    <p>${isSecond
      ?`You matched with ${opp} and are going <strong>second</strong>. The match will settle as soon as you finish.`
      :`No open match was waiting, so you created a new match and are going <strong>first</strong>. Once you finish, it waits in the queue for a random opponent.`}</p>
    <div style="border:1px solid var(--line);border-radius:8px;padding:12px;margin:14px auto;max-width:380px;text-align:left">
      <div><strong>Format:</strong> ${m.mode==='random1'?'Random 1 game':'Random 3 games'}</div>
      <div><strong>Stake:</strong> ${m.stake} tokens</div>
      <div><strong>Games:</strong> ${m.games.map(g=>GAME_META[g].name).join(', ')}</div>
    </div>
    <button id="qm-go">Start ${GAME_META[m.games[0]].name}</button>
  </div>`;
  $('#qm-go').onclick=()=>{
    activeMatch={type:'sb',id:m.id,role:m.role,stake:m.stake,seed:m.seed,queue:m.games,idx:0,scores:{}};
    runMatchStep();
  };
}

function statusLabel(m){
  if(m.status==='open')return 'Waiting for random opponent';
  if(m.status==='playing_p1'||m.status==='playing_p2')return 'In progress';
  if(m.status==='cancelled')return 'Cancelled (refunded)';
  const w=m.result_summary?.winner;
  if(w==='tie')return 'Tie (refunded)';
  return w===m.you_are?'You won!':'Opponent won';
}

async function submitSbMatch(){
  rng=Math.random;
  const m=activeMatch;
  stage.innerHTML=`<h1>Submitting scores…</h1><p class="muted">Saving your run to the server.</p>`;
  try{
    const res=await rpc('submit_match_scores',{p_match_id:m.id,p_scores:m.scores});
    if(res.status==='open'){
      stage.innerHTML=`<h1>Run Submitted!</h1>
        <p class="muted">Your match is now in the Quick Match queue (stake: ${m.stake} tokens). When a random player joins and plays the same seed, your tokens and match history will update automatically.</p>
        <div style="border:1px solid var(--line);border-radius:8px;padding:12px;margin:14px 0">
          ${m.queue.map(id=>`<div style="display:flex;justify-content:space-between;padding:4px 0"><span>${GAME_META[id].name}</span><strong>${fmtScore(id,m.scores[id])}</strong></div>`).join('')}
        </div>
        <button onclick="location.hash='versus'">Back to Quick Match</button> <button class="alt" onclick="location.hash=''">All games</button>`;
      return;
    }
    renderSbSummary({
      stake:res.stake,p1_username:res.p1_username,p2_username:res.p2_username,
      you_are:'p2',result_summary:res.summary
    });
  }catch(e){
    stage.innerHTML=`<h1>Could not submit</h1><p style="color:#c62828">${esc(e.message)}</p>
      <button id="retry">Try again</button> <button class="alt" onclick="location.hash='versus'">Back</button>`;
    $('#retry').onclick=submitSbMatch;
  }
}

function renderSbSummary(m){
  const s=m.result_summary,youP1=m.you_are==='p1';
  const myPts=youP1?s.pts_p1:s.pts_p2,oppPts=youP1?s.pts_p2:s.pts_p1;
  const won=s.winner===m.you_are,tie=s.winner==='tie';
  const title=tie?'Tie match':won?'You win!':'Opponent wins';
  const note=tie?`Equal game wins — ${m.stake} tokens refunded.`:won?`You won ${m.stake*2} tokens!`:`${esc(youP1?m.p2_username:m.p1_username)} won the ${m.stake*2}-token pot.`;
  stage.innerHTML=`<div class="center"><h1>${title}</h1><div class="score">${myPts} – ${oppPts}</div><p class="muted">${note}</p></div>
    <div style="border:1px solid var(--line);border-radius:8px;padding:12px;margin:14px 0">
      <div style="display:grid;grid-template-columns:1.3fr 1fr 1fr .8fr;gap:8px;font-weight:700;padding-bottom:6px;border-bottom:1px solid var(--line)">
        <span>Game</span><span>You</span><span>${esc(youP1?m.p2_username:m.p1_username)}</span><span>Result</span>
      </div>
      ${s.rows.map(r=>{
        const mine=youP1?r.p1:r.p2,theirs=youP1?r.p2:r.p1;
        const rw=r.winner==='tie'?'Tie':r.winner===m.you_are?'Win':'Loss';
        return `<div style="display:grid;grid-template-columns:1.3fr 1fr 1fr .8fr;gap:8px;padding:6px 0;border-bottom:1px solid var(--soft);font-size:14px">
          <span>${GAME_META[r.id].name}</span><span>${fmtScore(r.id,mine)}</span><span>${fmtScore(r.id,theirs)}</span><strong>${rw}</strong>
        </div>`;
      }).join('')}
    </div>
    <div class="center"><button onclick="location.hash='versus'">Back to Quick Match</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
}

/* ---------- Admin Panel (password-protected) ---------- */
let adminPw=sessionStorage.getItem('pgs-admin-pw')||'';
async function adminScreen(){
  if(!sbReady()){
    stage.innerHTML=`<h1>Admin Panel</h1><p class="muted">Add your Supabase keys to <code>game.js</code> first.</p><button class="alt" onclick="location.hash=''">All games</button>`;
    return;
  }
  if(!adminPw){renderAdminLock();return}
  stage.innerHTML=`<h1>Admin Panel</h1><p class="muted">Loading server data…</p>`;
  try{
    const d=await rpc('admin_overview',{p_admin_pw:adminPw},false);
    renderAdminDash(d);
  }catch(e){
    adminPw='';sessionStorage.removeItem('pgs-admin-pw');
    renderAdminLock(e.message);
  }
}

function renderAdminLock(err){
  stage.innerHTML=`<h1>Admin Panel</h1>
    <p class="muted">Enter the admin password to view your own token balance, adjust tokens, and monitor all current games.</p>
    ${err?`<p style="color:#c62828">${esc(err)}</p>`:''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:14px 0">
      <input id="ad-pw" type="password" placeholder="Admin password" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;width:240px">
      <button id="ad-go" style="margin-top:0">Unlock</button>
      <button class="alt" style="margin-top:0" onclick="location.hash=''">All games</button>
    </div>`;
  const go=()=>{adminPw=$('#ad-pw').value;sessionStorage.setItem('pgs-admin-pw',adminPw);adminScreen()};
  $('#ad-go').onclick=go;
  $('#ad-pw').onkeydown=e=>{if(e.key==='Enter')go()};
}

function renderAdminDash(d){
  const live=d.live_matches||[];
  stage.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
      <h1 style="margin:0">Admin Monitor</h1>
      <div style="display:flex;gap:8px">
        <button id="ad-ref" class="alt" style="margin-top:0">Refresh</button>
        <button id="ad-lock" class="alt" style="margin-top:0">Lock</button>
        <button class="alt" style="margin-top:0" onclick="location.hash=''">All games</button>
      </div>
    </div>
    <div style="border:1px solid var(--line);border-radius:10px;padding:16px;margin:14px 0;background:var(--soft)">
      ${d.me?`<strong>Your account:</strong> ${esc(d.me.username)} · <strong>${d.me.tokens} tokens</strong> (${d.me.wins}W-${d.me.losses}L-${d.me.ties}T)`:
        `<span class="muted">Not signed into a player account. <a href="#versus">Sign in</a> to also see your own token amount here.</span>`}
    </div>
    <h3 style="margin:16px 0 8px">Adjust player tokens</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:16px">
      <input id="t-user" type="text" value="${d.me?esc(d.me.username):''}" placeholder="Username" style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;width:160px">
      <input id="t-amt" type="number" value="100" style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;width:100px">
      <button id="t-add" style="margin-top:0">Add</button>
      <button id="t-set" class="alt" style="margin-top:0">Set exact</button>
    </div>
    <h3 style="margin:16px 0 8px">Live Tower Drop games (${live.length})</h3>
    <div style="display:grid;gap:8px;margin-bottom:18px">
      ${live.length?live.map(m=>`<div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;font-size:14px">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <strong>[${esc(m.status)}] ${esc(m.p1_username)} vs ${m.p2_username?esc(m.p2_username):'—'}</strong>
          <span>Stake: ${m.stake} · Turn #${m.turn_num} (${esc(m.turn_role)})</span>
        </div>
        ${m.winner_reason?`<div class="muted" style="margin-top:4px">Ended: ${esc(m.winner_reason)}</div>`:''}
        ${['waiting','active'].includes(m.status)?`<button class="alt ad-lcan" data-id="${m.id}" style="margin-top:8px;padding:5px 10px">Cancel & refund</button>`:''}
      </div>`).join(''):`<p class="muted">No live Tower Drop games yet.</p>`}
    </div>
    <h3 style="margin:16px 0 8px">Quick Match games (${d.matches.length})</h3>
    <div style="display:grid;gap:8px;margin-bottom:18px">
      ${d.matches.length?d.matches.map(m=>`<div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;font-size:14px">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <strong>[${esc(m.status)}] ${esc(m.p1_username)} vs ${m.p2_username?esc(m.p2_username):'—'}</strong>
          <span>Stake: ${m.stake} · Seed: ${esc(m.seed)}</span>
        </div>
        <div class="muted" style="margin-top:4px">Games: ${m.games.map(g=>GAME_META[g].name).join(', ')}</div>
        ${m.p1_scores?`<div style="margin-top:4px">P1: ${esc(JSON.stringify(m.p1_scores))}${m.p2_scores?` · P2: ${esc(JSON.stringify(m.p2_scores))}`:''}</div>`:''}
        ${['playing_p1','open','playing_p2'].includes(m.status)?`<button class="alt ad-can" data-id="${m.id}" style="margin-top:8px;padding:5px 10px">Cancel & refund</button>`:''}
      </div>`).join(''):`<p class="muted">No Quick Match games yet.</p>`}
    </div>
    <h3 style="margin:16px 0 8px">Players (${d.players.length})</h3>
    <div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;font-size:14px">
      ${d.players.map(p=>`<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--soft)">
        <span>${esc(p.username)} <span class="muted">(${p.wins}W-${p.losses}L-${p.ties}T)</span></span>
        <strong>${p.tokens} tokens</strong>
      </div>`).join('')||'<span class="muted">No players yet.</span>'}
    </div>`;
  $('#ad-ref').onclick=adminScreen;
  $('#ad-lock').onclick=()=>{adminPw='';sessionStorage.removeItem('pgs-admin-pw');adminScreen()};
  const adj=async mode=>{
    try{
      await rpc('admin_adjust_tokens',{p_admin_pw:adminPw,p_username:$('#t-user').value,p_amount:+$('#t-amt').value||0,p_mode:mode},false);
      adminScreen();
    }catch(e){alert(e.message)}
  };
  $('#t-add').onclick=()=>adj('add');
  $('#t-set').onclick=()=>adj('set');
  stage.querySelectorAll('.ad-can').forEach(b=>b.onclick=async()=>{
    try{await rpc('admin_cancel_match',{p_admin_pw:adminPw,p_match_id:b.dataset.id},false);adminScreen()}catch(e){alert(e.message)}
  });
  stage.querySelectorAll('.ad-lcan').forEach(b=>b.onclick=async()=>{
    try{await rpc('admin_cancel_live_match',{p_admin_pw:adminPw,p_match_id:b.dataset.id},false);adminScreen()}catch(e){alert(e.message)}
  });
}

/* ---------- Challenge a Friend (Link Mode) ---------- */
function cleanSeed(s){return String(s||'').toUpperCase().replace(/[^A-Z0-9_-]/g,'').slice(0,16)}
function randomSeed(){
  const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out='';for(let i=0;i<6;i++)out+=chars[Math.floor(Math.random()*chars.length)];
  return out;
}
function encodeMatch(obj){
  const bytes=new TextEncoder().encode(JSON.stringify(obj));
  let bin='';bytes.forEach(b=>bin+=String.fromCharCode(b));
  return btoa(bin).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function decodeMatch(raw){
  try{
    let s=String(raw||'').trim();
    const idx=s.indexOf('#friend=');
    if(idx>=0)s=s.slice(idx+8);
    s=s.replace(/-/g,'+').replace(/_/g,'/');
    while(s.length%4)s+='=';
    const bin=atob(s);
    const bytes=Uint8Array.from(bin,c=>c.charCodeAt(0));
    const obj=JSON.parse(new TextDecoder().decode(bytes));
    if(!obj||typeof obj.seed!=='string'||!Array.isArray(obj.games)||!obj.games.length)return null;
    if(!obj.games.every(g=>GAME_META[g]))return null;
    return{seed:cleanSeed(obj.seed)||randomSeed(),games:obj.games,scores:obj.scores&&typeof obj.scores==='object'?obj.scores:null};
  }catch(e){return null}
}

function friendScreen(challenge){
  if(challenge&&challenge.scores){
    stage.innerHTML=`<h1>Challenge Received</h1>
      <p class="muted">Seed: <strong>${challenge.seed}</strong> · ${challenge.games.length} ${challenge.games.length===1?'game':'games'}: ${challenge.games.map(g=>GAME_META[g].name).join(', ')}</p>
      <p class="muted">You will play the exact same seeded rounds. Each game keeps its own scoring.</p>
      <button id="v-go">Play challenge</button> <button class="alt" onclick="location.hash=''">All games</button>`;
    $('#v-go').onclick=()=>{
      activeMatch={type:'friend',seed:challenge.seed,queue:challenge.games.slice(),idx:0,scores:{},opponent:challenge.scores};
      runMatchStep();
    };
    return;
  }
  const initSeed=challenge?challenge.seed:randomSeed();
  const initGames=challenge?new Set(challenge.games):new Set(['color','size','memory']);
  stage.innerHTML=`<h1>Challenge a Friend</h1>
    <p class="muted">Pick which games to play and a shared seed, or paste a friend's link/code below.</p>
    <div style="display:flex;gap:8px;align-items:center;margin:12px 0 18px">
      <input id="f-in" type="text" placeholder="Paste friend's challenge link or code" style="flex:1;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:14px">
      <button id="f-open" class="alt" style="margin-top:0">Open</button>
    </div>
    <div style="margin:14px 0">
      <label for="m-seed"><strong>Match seed</strong></label>
      <div style="display:flex;gap:8px;align-items:center;margin-top:6px">
        <input id="m-seed" type="text" value="${initSeed}" maxlength="16" style="padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:15px;width:150px">
        <button id="m-rnd" class="alt" type="button" style="margin-top:0">New seed</button>
      </div>
    </div>
    <div style="margin:14px 0">
      <strong>Games</strong>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 10px">
        <button id="p-all" class="alt" type="button" style="margin-top:0">All 7</button>
        <button id="p-3" class="alt" type="button" style="margin-top:0">Random 3</button>
        <button id="p-1" class="alt" type="button" style="margin-top:0">Random 1</button>
      </div>
      <div id="m-list" style="display:grid;gap:6px">
        ${GAME_IDS.map(id=>`<label style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:8px;cursor:pointer">
          <span><input type="checkbox" value="${id}" ${initGames.has(id)?'checked':''}> ${GAME_META[id].name}</span>
          <span class="muted" style="font-size:13px">${GAME_META[id].higherIsBetter?'higher':'lower'} ${GAME_META[id].unit}</span>
        </label>`).join('')}
      </div>
    </div>
    <button id="m-start">Start challenge</button> <button class="alt" onclick="location.hash=''">All games</button>`;
  $('#f-open').onclick=()=>{
    const d=decodeMatch($('#f-in').value);
    if(!d){alert('That does not look like a valid challenge link or code.');return}
    location.hash='friend='+encodeMatch(d);
  };
  $('#m-rnd').onclick=()=>{$('#m-seed').value=randomSeed()};
  const setChecks=ids=>stage.querySelectorAll('#m-list input').forEach(c=>{c.checked=ids.includes(c.value)});
  $('#p-all').onclick=()=>setChecks(GAME_IDS);
  $('#p-3').onclick=()=>{const a=GAME_IDS.slice().sort(()=>Math.random()-.5);setChecks(a.slice(0,3))};
  $('#p-1').onclick=()=>setChecks([GAME_IDS[Math.floor(Math.random()*GAME_IDS.length)]]);
  $('#m-start').onclick=()=>{
    const queue=[...stage.querySelectorAll('#m-list input:checked')].map(c=>c.value);
    if(!queue.length){alert('Pick at least one game.');return}
    const seed=cleanSeed($('#m-seed').value)||randomSeed();
    activeMatch={type:'friend',seed,queue,idx:0,scores:{},opponent:null};
    runMatchStep();
  };
}

function showFriendDone(){
  rng=Math.random;
  const m=activeMatch;
  const myCode=encodeMatch({seed:m.seed,games:m.queue,scores:m.scores});
  const myLink=`${location.origin}${location.pathname}#friend=${myCode}`;
  if(m.opponent){renderFriendScorecard(m.queue,m.scores,m.opponent,myCode);return}
  stage.innerHTML=`<h1>Your Run Is Done</h1>
    <p class="muted">Seed: <strong>${m.seed}</strong>. Send the challenge link to a friend so they play the exact same rounds.</p>
    <div style="border:1px solid var(--line);border-radius:8px;padding:12px;margin:12px 0">
      ${m.queue.map(id=>`<div style="display:flex;justify-content:space-between;padding:4px 0"><span>${GAME_META[id].name}</span><strong>${fmtScore(id,m.scores[id])}</strong></div>`).join('')}
    </div>
    <p style="margin:12px 0 4px"><strong>Challenge link</strong></p>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:14px">
      <input id="m-link" type="text" readonly value="${myLink}" style="flex:1;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px">
      <button id="m-copy" type="button" style="margin-top:0">Copy</button>
    </div>
    <p style="margin:14px 0 4px"><strong>Compare when your friend finishes</strong></p>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:16px">
      <input id="m-opp" type="text" placeholder="Paste friend's result code" style="flex:1;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:14px">
      <button id="m-cmp" type="button" style="margin-top:0">Compare</button>
    </div>
    <button class="alt" onclick="location.hash=''">All games</button>`;
  $('#m-copy').onclick=async()=>{
    const inp=$('#m-link');inp.select();
    try{await navigator.clipboard.writeText(inp.value);$('#m-copy').textContent='Copied'}catch(e){}
  };
  $('#m-cmp').onclick=()=>{
    const opp=decodeMatch($('#m-opp').value);
    if(!opp||!opp.scores||opp.seed!==m.seed||opp.games.join(',')!==m.queue.join(',')){alert('Result code does not match this seed and game list.');return}
    renderFriendScorecard(m.queue,m.scores,opp.scores,null);
  };
}

function renderFriendScorecard(queue,myScores,oppScores,myCode){
  const res=scoreMatch(queue,myScores,oppScores);
  const title=res.winner==='a'?'You win!':res.winner==='b'?'Opponent wins':'Tie match';
  stage.innerHTML=`<div class="center"><h1>${title}</h1><div class="score">${res.ptsA} – ${res.ptsB}</div></div>
    <div style="border:1px solid var(--line);border-radius:8px;padding:12px;margin:14px 0">
      <div style="display:grid;grid-template-columns:1.3fr 1fr 1fr .8fr;gap:8px;font-weight:700;padding-bottom:6px;border-bottom:1px solid var(--line)">
        <span>Game</span><span>You</span><span>Them</span><span>Result</span>
      </div>
      ${res.rows.map(r=>`<div style="display:grid;grid-template-columns:1.3fr 1fr 1fr .8fr;gap:8px;padding:6px 0;border-bottom:1px solid var(--soft);font-size:14px">
        <span>${GAME_META[r.id].name}</span><span>${fmtScore(r.id,r.a)}</span><span>${fmtScore(r.id,r.b)}</span>
        <strong>${r.w==='a'?'Win':r.w==='b'?'Loss':'Tie'}</strong>
      </div>`).join('')}
    </div>
    ${myCode?`<p style="margin:12px 0 4px"><strong>Your result code (send back)</strong></p>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:16px">
        <input id="b-code" type="text" readonly value="${myCode}" style="flex:1;padding:9px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px">
        <button id="b-copy" type="button" style="margin-top:0">Copy</button>
      </div>`:''}
    <div class="center"><button id="m-again">New challenge</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
  if(myCode)$('#b-copy').onclick=async()=>{
    const inp=$('#b-code');inp.select();
    try{await navigator.clipboard.writeText(inp.value);$('#b-copy').textContent='Copied'}catch(e){}
  };
  $('#m-again').onclick=()=>{activeMatch=null;location.hash='friend'};
}

/* ---------- Color Match ---------- */
function hsv2rgb(h,s,v){const f=n=>{const k=(n+h/60)%6;return (v-v*s*Math.max(0,Math.min(k,4-k,1)))*255};return[f(5),f(3),f(1)]}
const rgbCss=c=>`rgb(${c.map(Math.round).join(',')})`;
function colorScore(a,b){const d=Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);return Math.max(0,Math.round(100-d*0.45))}

function drawWheel(cv){
  const S=cv.width,R=S/2,ctx=cv.getContext('2d'),img=ctx.createImageData(S,S);
  for(let y=0;y<S;y++)for(let x=0;x<S;x++){
    const dx=x+.5-R,dy=y+.5-R,r=Math.hypot(dx,dy),i=(y*S+x)*4;
    if(r>R)continue;
    const h=(Math.atan2(dy,dx)*180/Math.PI+360)%360,c=hsv2rgb(h,r/R,1);
    img.data[i]=c[0];img.data[i+1]=c[1];img.data[i+2]=c[2];img.data[i+3]=r>R-1?255*(R-r):255;
  }
  ctx.putImageData(img,0,0);
}

function colorGame(){
  let round=0,total=0,target;
  stage.innerHTML=`<h1>Color Match</h1>
    <p class="muted">A color shows for 3 seconds. Then pick it from memory on the color wheel: drag the dot to choose the color, and use the brightness slider to make it lighter or darker. ${ROUNDS} rounds, up to ${ROUNDS*100} points.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=next;
  function next(){
    round++;
    target=hsv2rgb(rnd(0,360),rnd(.35,1),rnd(.35,1));
    stage.innerHTML=`<p class="muted center">Round ${round} of ${ROUNDS}. Remember this color.</p>
      <div class="swatch" style="background:${rgbCss(target)}"></div><p class="big center" id="t">3</p>`;
    let n=3;
    timer=setInterval(()=>{n--;if(n<=0){clearInterval(timer);guess()}else $('#t').textContent=n},1000);
  }
  function guess(){
    stage.innerHTML=`<p class="muted center">Round ${round} of ${ROUNDS}. Pick the color you saw.</p>
      <div class="picker">
        <div class="wheel" id="wheel"><canvas width="240" height="240"></canvas><div class="shade" id="shade"></div><div class="dot" id="dot"></div></div>
        <div class="bright"><label for="v">Brightness</label><input id="v" type="range" min="0" max="100" value="100"></div>
        <div class="preview" id="pv"></div>
      </div>
      <div class="center"><button id="ok">Submit</button></div>`;
    drawWheel($('#wheel canvas'));
    let H=0,Sat=0,V=1;
    const cur=()=>hsv2rgb(H,Sat,V);
    function upd(){
      const R=120,a=H*Math.PI/180;
      const d=$('#dot');d.style.left=(R+Math.cos(a)*Sat*R)+'px';d.style.top=(R+Math.sin(a)*Sat*R)+'px';
      d.style.background=rgbCss(cur());
      $('#shade').style.opacity=1-V;
      $('#v').style.background=`linear-gradient(to right,#000,${rgbCss(hsv2rgb(H,Sat,1))})`;
      $('#pv').style.background=rgbCss(cur());
    }
    const w=$('#wheel');
    function move(e){
      const b=w.getBoundingClientRect(),k=240/b.width;
      const dx=(e.clientX-b.left-b.width/2)*k,dy=(e.clientY-b.top-b.height/2)*k;
      H=(Math.atan2(dy,dx)*180/Math.PI+360)%360;Sat=Math.min(1,Math.hypot(dx,dy)/120);upd();
    }
    w.onpointerdown=e=>{w.setPointerCapture(e.pointerId);move(e)};
    w.onpointermove=e=>{if(w.hasPointerCapture(e.pointerId))move(e)};
    $('#v').oninput=e=>{V=e.target.value/100;upd()};
    upd();
    $('#ok').onclick=()=>result(cur());
  }
  function result(g){
    const sc=colorScore(target,g);total+=sc;
    const last=round>=ROUNDS;
    stage.innerHTML=`<div class="center"><div class="score">${sc} / 100</div>
      <p class="muted">Round ${round} of ${ROUNDS}. Total: ${total}</p></div>
      <div class="pair"><div><div class="swatch" style="background:${rgbCss(target)}"></div><p class="center muted">Target</p></div>
      <div><div class="swatch" style="background:${rgbCss(g)}"></div><p class="center muted">Yours</p></div></div>
      <div class="center"><button id="nx">${last?'See final score':'Next round'}</button></div>`;
    $('#nx').onclick=last?end:next;
  }
  function end(){
    finishGame('color',total,()=>{
      const b=best('color',total);
      stage.innerHTML=`<div class="center"><h1>Final score</h1><div class="score">${total} / ${ROUNDS*100}</div>
        <p class="muted">Your best: ${b}</p>
        <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
      $('#again').onclick=colorGame;
    });
  }
}

/* ---------- Size Match ---------- */
/* [name, emoji, size in meters, what is measured]. Sizes are typical or canon values. */
const THINGS=[
 ["Paperclip","📎",.033,"length"],["House key","🔑",.06,"length"],["Tennis ball","🎾",.067,"diameter"],["Apple","🍎",.08,"diameter"],
 ["Coffee cup","☕",.095,"height"],["Smartphone","📱",.15,"height"],["Toothbrush","🪥",.18,"length"],["Scissors","✂️",.18,"length"],
 ["Banana","🍌",.19,"length"],["Pencil","✏️",.19,"length"],["Soccer ball","⚽",.22,"diameter"],["Hardcover book","📕",.23,"height"],
 ["Basketball","🏀",.24,"diameter"],["Laptop (13–15 in)","💻",.33,"width"],["Hammer","🔨",.33,"length"],["Large pizza (14 in)","🍕",.36,"diameter"],
 ["Dining chair","🪑",.9,"height"],["Acoustic guitar","🎸",1,"length"],["Piano keyboard (88 keys)","🎹",1.23,"width"],["Bicycle","🚲",1.75,"length"],
 ["Door","🚪",2.03,"height"],["Queen bed","🛏️",2.03,"length"],["3-seat sofa","🛋️",2.1,"width"],["Car","🚗",4.5,"length"],
 ["School bus","🚌",11,"length"],["Boeing 737","✈️",39.5,"length"],["Giant sequoia (General Sherman)","🌲",83.8,"height"],
 ["Statue of Liberty (to torch)","🗽",93,"height"],["Saturn V rocket","🚀",110.6,"height"],["Eiffel Tower","🗼",330,"height"],
 ["Ant","🐜",.005,"length"],["Honeybee","🐝",.015,"length"],["House mouse","🐭",.08,"length"],["Monarch butterfly","🦋",.095,"wingspan"],
 ["Rabbit","🐇",.4,"length"],["Cat","🐈",.46,"length"],["Labrador","🐕",.57,"height"],["Emperor penguin","🐧",1.2,"height"],
 ["Horse","🐎",1.6,"height"],["Human adult","🧍",1.7,"height"],["Hippo","🦛",3.5,"length"],["African elephant","🐘",3.3,"height"],
 ["Great white shark","🦈",4.5,"length"],["Giraffe","🦒",5.2,"height"],["Blue whale","🐋",25,"length"],
 ["T. rex","🦖",12,"length"],["Velociraptor","🦖",1.8,"length"],["Triceratops","🦖",8.5,"length"],["Brontosaurus","🦕",22,"length"],
 ["Yoda","👽",.66,"height"],["Darth Vader","🥷",2.03,"height"],["Chewbacca","🦍",2.29,"height"],
 ["Godzilla (1954)","🦖",50,"height"],["Godzilla (2014)","🦖",108,"height"]
];
function fmt(m){
  if(m>=1000)return (m/1000)+" km";
  if(m>=1)return (+m.toPrecision(3))+" m";
  if(m>=.01)return (+(m*100).toPrecision(3))+" cm";
  return (+(m*1000).toPrecision(3))+" mm";
}
function sizeGame(){
  let round=0,total=0,used=new Set();
  const cap=Math.max(90,Math.min(220,(innerWidth-120)/2.3)),MIN=5;
  stage.innerHTML=`<h1>Size Match</h1>
    <p class="muted">Two things appear. One stays fixed, and its real size is shown. Drag the slider to resize the other so the two match their real-life size difference. The bracket on each item shows which measurement counts, such as height or length. The emoji are just stand-ins, so go by the label. ${ROUNDS} rounds, up to ${ROUNDS*100} points.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=next;
  function pick(){
    for(;;){
      const a=THINGS[Math.floor(rng()*THINGS.length)],b=THINGS[Math.floor(rng()*THINGS.length)];
      const r=b[2]/a[2];
      if(a===b||used.has(a[0])||used.has(b[0])||r>15||r<1/15||(r>.9&&r<1.1))continue;
      used.add(a[0]);used.add(b[0]);return[a,b,r];
    }
  }
  function next(){
    round++;
    const[a,b,r]=pick();
    let F,T;
    if(r>1){T=rnd(.6,1)*cap;F=T/r}else{F=rnd(.6,1)*cap;T=F*r}
    guess(a,b,r,F,T);
  }
  const box=(t,px,id)=>{
    const v=t[3]==='height',g=`<div class="glyph" ${id?`id="${id}"`:''} style="width:${px}px;height:${px}px;font-size:${px*.8}px">${t[1]}</div>`;
    return v?`<div class="row">${g}<div class="dimv" style="height:${px}px"></div></div>`
            :`<div>${g}<div class="dimh" style="width:${px}px"></div></div>`;
  };
  const item=(t,px,label,id)=>`<div class="item">${box(t,px,id)}<div class="n">${label}</div></div>`;
  function guess(a,b,r,F,T){
    stage.innerHTML=`<p class="muted center">Round ${round} of ${ROUNDS}. Resize the ${b[0]} to match real-life scale next to the ${a[0]}.</p>
      <div class="stage">${item(a,F,`${a[0]} (fixed)<br><strong>${a[3]}: ${fmt(a[2])}</strong>`)}
      ${item(b,60,`${b[0]}<br>${b[3]}`,'mv')}</div>
      <input id="sl" type="range" min="0" max="1000" value="500" style="width:100%;accent-color:#1a1a1a" aria-label="Size of ${b[0]}">
      <div class="center"><button id="ok">Submit</button></div>`;
    const px=()=>MIN*Math.pow(cap*1.15/MIN,$('#sl').value/1000);
    const mv=$('#mv'),dim=mv.parentNode.querySelector('.dimh,.dimv');
    const upd=()=>{const p=px();mv.style.width=mv.style.height=p+'px';mv.style.fontSize=p*.8+'px';
      if(b[3]==='height')dim.style.height=p+'px';else dim.style.width=p+'px'};
    $('#sl').oninput=upd;upd();
    $('#ok').onclick=()=>result(a,b,r,F,T,px());
  }
  function result(a,b,r,F,T,g){
    const err=Math.abs(Math.log(g/T)),sc=Math.max(0,Math.round(100*(1-err/Math.log(4))));
    total+=sc;const off=Math.exp(err),last=round>=ROUNDS;
    const rel=r>=1?`${(+r.toPrecision(2))}× bigger`:`${(+(1/r).toPrecision(2))}× smaller`;
    stage.innerHTML=`<div class="center"><div class="score">${sc} / 100</div>
      <p class="muted">Round ${round} of ${ROUNDS}. Total: ${total}</p></div>
      <div class="stage">${item(a,F,a[0])}${item(b,g,'Your '+b[0])}${item(b,T,'Actual '+b[0])}</div>
      <p class="center">${a[0]} ${a[3]}: about ${fmt(a[2])}.<br>${b[0]} ${b[3]}: about ${fmt(b[2])}.<br>The ${b[0]} is ${rel}. You were off by ${(+off.toPrecision(2))}×.</p>
      <div class="center"><button id="nx">${last?'See final score':'Next round'}</button></div>`;
    $('#nx').onclick=last?end:next;
  }
  function end(){
    finishGame('size',total,()=>{
      const bs=best('size',total);
      stage.innerHTML=`<div class="center"><h1>Final score</h1><div class="score">${total} / ${ROUNDS*100}</div>
        <p class="muted">Your best: ${bs}</p>
        <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
      $('#again').onclick=sizeGame;
    });
  }
}

/* ---------- Pattern Memory ---------- */
function memoryGame(){
  const PER=3,MAXSTRIKES=3;
  let size=2,done=0,score=0,strikes=0,lit,k;
  stage.innerHTML=`<h1>Pattern Memory</h1>
    <p class="muted">A grid flashes some lit squares. Once it goes blank, tap the squares that were lit and submit. Solve ${PER} patterns to move up a grid size, starting at 2×2. Each correct pattern scores one point per lit square. ${MAXSTRIKES} wrong answers ends the game.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=next;
  const status=()=>`<p class="muted center">Grid ${size}×${size}, pattern ${done+1} of ${PER}. Score ${score}. Strikes ${'●'.repeat(strikes)}${'○'.repeat(MAXSTRIKES-strikes)}</p>`;
  const grid=cls=>`<div class="mgrid" style="grid-template-columns:repeat(${size},1fr)">${
    Array.from({length:size*size},(_,i)=>`<button class="cell ${cls(i)}" data-i="${i}" aria-label="Square ${i+1}"></button>`).join('')}</div>`;
  function next(){
    k=Math.max(2,Math.floor(size*size*.4));
    lit=new Set();
    while(lit.size<k)lit.add(Math.floor(rng()*size*size));
    stage.innerHTML=status()+`<p class="center"><strong>Memorize the lit squares</strong></p>`+grid(i=>lit.has(i)?'on':'');
    timer=setTimeout(guess,Math.min(4500,1000+400*k));
  }
  function guess(){
    const sel=new Set();
    stage.innerHTML=status()+`<p class="center" id="cnt"></p>`+grid(()=>'')+`<div class="center"><button id="ok">Submit</button></div>`;
    const cnt=()=>$('#cnt').textContent=`Tap the squares that were lit. Selected ${sel.size} of ${k}.`;
    cnt();
    stage.querySelectorAll('.cell').forEach(c=>c.onclick=()=>{
      const i=+c.dataset.i;
      if(sel.has(i)){sel.delete(i);c.classList.remove('sel')}else{sel.add(i);c.classList.add('sel')}
      cnt();
    });
    $('#ok').onclick=()=>result(sel);
  }
  function result(sel){
    const ok=sel.size===k&&[...lit].every(i=>sel.has(i));
    let msg;
    if(ok){score+=k;done++;msg=`Correct! +${k} points.`;
      if(done>=PER){size++;done=0;msg+=` Next up: ${size}×${size}.`}}
    else{strikes++;msg=`Not quite. Strike ${strikes} of ${MAXSTRIKES}.`}
    const over=strikes>=MAXSTRIKES;
    const shown=grid(i=>lit.has(i)?(sel.has(i)?'on':'miss'):(sel.has(i)?'bad':''));
    stage.innerHTML=`<p class="center big">${ok?'✓':'✗'}</p><p class="center">${msg}</p>`+
      shown.replace(/<button/g,'<button disabled')+
      `<p class="center muted legend">Filled: correct. Dashed: missed. Red: wrong pick.</p>
      <div class="center"><button id="nx">${over?'See final score':'Next pattern'}</button></div>`;
    $('#nx').onclick=over?end:next;
  }
  function end(){
    finishGame('memory',score,()=>{
      const b=best('memory',score);
      stage.innerHTML=`<div class="center"><h1>Game over</h1><div class="score">${score} points</div>
        <p class="muted">You reached ${size}×${size}. Your best: ${b}</p>
        <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
      $('#again').onclick=memoryGame;
    });
  }
}

/* ---------- Quick Count ---------- */
function countGame(){
  const MAXSTRIKES=3,PER=3,MAXSIZE=5;
  const flashMs=()=>300+30*(size-2);
  let size=2,done=0,round=1,score=0,strikes=0,k=0,last=0,lit=new Set(),finished=false;
  stage.innerHTML=`<h1>Quick Count</h1>
    <p class="muted">Squares light up on a grid for a split second. Count how many were lit and type the number. Every flash has a random number of squares, from 1 up to one less than the whole grid. After ${PER} flashes the grid grows by one size, starting at 2×2 and ending at ${MAXSIZE}×${MAXSIZE}. A correct answer scores the number of lit squares. ${MAXSTRIKES} wrong answers ends the game.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=ready;
  const status=()=>`<p class="muted center">Grid ${size}×${size}, flash ${done+1} of ${PER}. Score ${score}. Strikes ${'●'.repeat(strikes)}${'○'.repeat(MAXSTRIKES-strikes)}</p>`;
  const grid=cls=>`<div class="mgrid" style="grid-template-columns:repeat(${size},1fr)">${
    Array.from({length:size*size},(_,i)=>`<button class="cell ${cls(i)}" disabled aria-label="Square ${i+1}"></button>`).join('')}</div>`;
  function ready(){
    const total=size*size;
    do{k=1+Math.floor(rng()*(total-1))}while(k===last);
    last=k;
    lit=new Set();
    while(lit.size<k)lit.add(Math.floor(rng()*total));
    stage.innerHTML=status()+grid(()=>'')+`<p class="center muted">Ready? The squares light up for a split second.</p>
      <div class="center"><button id="fl">Flash</button></div>`;
    $('#fl').onclick=()=>{
      stage.innerHTML=status()+grid(()=>'')+`<p class="center muted">Get ready…</p>`;
      timer=setTimeout(()=>{
        stage.innerHTML=status()+grid(i=>lit.has(i)?'on':'')+`<p class="center muted">&nbsp;</p>`;
        timer=setTimeout(ask,flashMs());
      },700);
    };
  }
  function ask(){
    stage.innerHTML=status()+grid(()=>'')+`<p class="center"><strong>How many squares were lit?</strong></p>
      <div class="center"><input id="num" class="numin" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="2" autocomplete="off" aria-label="Number of lit squares"></div>
      <div class="center"><button id="ok">Submit</button></div>`;
    const inp=$('#num');inp.focus();
    const go=()=>{if(/^\d+$/.test(inp.value))result(+inp.value)};
    $('#ok').onclick=go;
    inp.onkeydown=e=>{if(e.key==='Enter')go()};
  }
  function result(g){
    const ok=g===k;
    let msg;
    if(ok){score+=k;msg=`Correct! There were ${k}. +${k} points.`}
    else{strikes++;msg=`Not quite. There were ${k} and you said ${g}. Strike ${strikes} of ${MAXSTRIKES}.`}
    const shown=grid(i=>lit.has(i)?'on':'');
    round++;done++;
    if(done>=PER){done=0;if(size<MAXSIZE){size++;msg+=` Next up: ${size}×${size}.`}else{finished=true;msg+=` You cleared the ${MAXSIZE}×${MAXSIZE} grid!`}}
    const over=strikes>=MAXSTRIKES||finished;
    stage.innerHTML=`<p class="center big">${ok?'✓':'✗'}</p><p class="center">${msg}</p>`+shown+
      `<div class="center"><button id="nx">${over?'See final score':'Next flash'}</button></div>`;
    $('#nx').onclick=over?end:ready;
  }
  function end(){
    finishGame('count',score,()=>{
      const b=best('count',score);
      stage.innerHTML=`<div class="center"><h1>${finished?'You finished!':'Game over'}</h1><div class="score">${score} points</div>
        <p class="muted">${finished?`You cleared every grid up to ${MAXSIZE}×${MAXSIZE}.`:`You reached ${size}×${size}.`} Your best: ${b}</p>
        <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
      $('#again').onclick=countGame;
    });
  }
}

/* ---------- Sequence Memory ---------- */
function sequenceGame(){
  const PADS=[["Green","g"],["Red","r"],["Yellow","y"],["Blue","b"]];
  let seq=[],pos=0,locked=true;
  stage.innerHTML=`<h1>Sequence Memory</h1>
    <p class="muted">Four colored pads light up in a pattern. Watch it, then tap the same pads in the same order. Each round adds one more step to the pattern, and the playback gets a bit faster. One wrong tap ends the game. Your score is the longest pattern you repeat correctly.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=()=>{
    stage.innerHTML=`<p class="muted center" id="st"></p>
      <div class="simon locked" id="sm">${PADS.map((p,i)=>`<button class="pad ${p[1]}" data-i="${i}" aria-label="${p[0]}"></button>`).join('')}</div>
      <p class="center" id="msg"><strong>&nbsp;</strong></p>`;
    const pads=[...stage.querySelectorAll('.pad')];
    pads.forEach(p=>p.onclick=()=>tap(+p.dataset.i));
    next();
  };
  const say=t=>{const m=$('#msg');if(m)m.innerHTML=`<strong>${t}</strong>`};
  const flash=(i,ms)=>{const p=stage.querySelectorAll('.pad')[i];if(!p)return;p.classList.add('lit');setTimeout(()=>p.classList.remove('lit'),ms)};
  function next(){
    seq.push(Math.floor(rng()*4));pos=0;locked=true;
    $('#sm').classList.add('locked');
    $('#st').textContent=`Round ${seq.length}. Score ${seq.length-1}.`;
    say('Watch…');
    const on=Math.max(250,600-25*(seq.length-1)),gap=Math.max(120,250-10*seq.length);
    let i=0;
    timer=setTimeout(function step(){
      if(i>=seq.length){locked=false;$('#sm').classList.remove('locked');say('Your turn');return}
      flash(seq[i],on);i++;
      timer=setTimeout(step,on+gap);
    },700);
  }
  function tap(i){
    if(locked)return;
    if(i!==seq[pos]){
      locked=true;$('#sm').classList.add('locked');
      say(`Wrong pad. The next one was ${PADS[seq[pos]][0].toLowerCase()}.`);
      flash(seq[pos],900);
      timer=setTimeout(end,1600);return;
    }
    flash(i,160);pos++;
    if(pos===seq.length){
      locked=true;$('#sm').classList.add('locked');
      $('#st').textContent=`Round ${seq.length}. Score ${seq.length}.`;
      say('Correct!');
      timer=setTimeout(next,900);
    }
  }
  function end(){
    const score=seq.length-1;
    finishGame('sequence',score,()=>{
      const b=best('sequence',score);
      stage.innerHTML=`<div class="center"><h1>Game over</h1><div class="score">${score}</div>
        <p class="muted">${score===1?'step':'steps'} repeated correctly. Your best: ${b}</p>
        <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
      $('#again').onclick=sequenceGame;
    });
  }
}

/* ---------- Memory Match ---------- */
function matchGame(){
  const LEVELS=[[2,2],[3,2],[4,2],[4,3],[4,4],[5,4],[6,4],[6,5]];
  const POOL=["🍎","🍌","🍇","🍉","🍓","🍒","🥝","🍕","🚗","🚀","⚽","🎸","🐶","🐱","🐸","🐼","🦊","🌵","🌻","⭐"];
  const shuffle=a=>{a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a};
  let lv=0,totalMoves=0,totalTarget=0;
  const target=pairs=>pairs*2;
  const bestLow=v=>{try{const k='pgs-match-moves',b=Math.min(+localStorage.getItem(k)||Infinity,v);localStorage.setItem(k,b);return b}catch(e){return v}};
  stage.innerHTML=`<h1>Memory Match</h1>
    <p class="muted">All the cards start face down. Flip two at a time to find matching pairs. Matches stay face up, and mismatches flip back, so remember where things are. You start with a 2×2 grid, and every level adds more pairs. There are ${LEVELS.length} levels. Each level has a target number of moves, which is a good result for someone with a solid memory, and not the bare minimum. A move is two flips.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=play;
  function play(){
    const cols=LEVELS[lv][0],rows=LEVELS[lv][1],pairs=cols*rows/2;
    const faces=shuffle(POOL).slice(0,pairs),deck=shuffle([...faces,...faces]);
    const fs=cols<=3?40:cols===4?34:cols===5?30:26;
    let first=-1,moves=0,found=0,busy=false;
    stage.innerHTML=`<p class="muted center" id="st"></p>
      <div class="cgrid" style="grid-template-columns:repeat(${cols},1fr);max-width:${cols*88}px">${
        deck.map((_,i)=>`<button class="mcard" data-i="${i}" style="font-size:${fs}px" aria-label="Card ${i+1}"></button>`).join('')}</div>`;
    const cards=[...stage.querySelectorAll('.mcard')];
    const st=()=>$('#st').textContent=`Level ${lv+1} of ${LEVELS.length}, ${cols}×${rows}. Moves ${moves} (target ${target(pairs)}). Pairs found ${found} of ${pairs}.`;
    st();
    cards.forEach((c,i)=>c.onclick=()=>{
      if(busy||c.classList.contains('up')||c.classList.contains('done'))return;
      c.classList.add('up');c.textContent=deck[i];
      if(first<0){first=i;return}
      moves++;
      const a=first;first=-1;
      if(deck[a]===deck[i]){
        cards[a].classList.add('done');c.classList.add('done');found++;st();
        if(found===pairs){busy=true;timer=setTimeout(finish,700)}
      }else{
        busy=true;st();
        timer=setTimeout(()=>{[cards[a],c].forEach(x=>{x.classList.remove('up');x.textContent=''});busy=false},800);
      }
    });
    function finish(){
      const t=target(pairs);totalMoves+=moves;totalTarget+=t;
      const last=lv>=LEVELS.length-1;
      const verdict=moves<t?'Under target. Great memory!':moves===t?'Right on target.':moves<=t*1.25?'Just over target.':'Over target.';
      stage.innerHTML=`<div class="center"><div class="score">${moves} moves</div>
        <p>${verdict}</p>
        <p class="muted">Level ${lv+1} of ${LEVELS.length}, ${cols}×${rows}. Target: ${t} moves. Total so far: ${totalMoves} moves (target ${totalTarget}).</p>
        <button id="nx">${last?'See final result':`Next level (${LEVELS[lv+1][0]}×${LEVELS[lv+1][1]})`}</button></div>`;
      $('#nx').onclick=()=>{if(last)end();else{lv++;play()}};
    }
  }
  function end(){
    finishGame('match',totalMoves,()=>{
      const b=bestLow(totalMoves);
      stage.innerHTML=`<div class="center"><h1>All levels cleared!</h1><div class="score">${totalMoves} moves</div>
        <p>${totalMoves<=totalTarget?'You beat the combined target of':'The combined target was'} ${totalTarget} moves.</p>
        <p class="muted">Your fewest total moves: ${b}</p>
        <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
      $('#again').onclick=matchGame;
    });
  }
}

/* ---------- Lock Pick ---------- */
let lockKey=null;
function lockGame(){
  if(lockKey){document.removeEventListener('keydown',lockKey);lockKey=null}
  stage.innerHTML=`<h1>Lock Pick</h1>
    <p class="muted">A dot spins around a ring. Tap when it is on the dark bar. Every time you hit it, the dot reverses, speeds up, and the bar gets smaller. Tap at the wrong time and the lock jams. Tap the ring or press the space bar. Your score is how many hits in a row.</p>
    <button id="go">Start</button>`;
  $('#go').onclick=run;
  function run(){
    stage.innerHTML=`<p class="muted center" id="st">Tap the ring (or press space) to begin.</p>
      <canvas id="lk" class="lock" width="640" height="640" aria-label="Lock Pick game. Tap when the dot is on the bar."></canvas>`;
    const cv=$('#lk'),ctx=cv.getContext('2d');ctx.scale(2,2);
    const C=160,R=110,TAU=Math.PI*2;
    const START_SPEED=2.0,SPEED_UP=.12,MAX_SPEED=6;
    const START_HALF=.32,SHRINK=.01,MIN_HALF=.06;
    let th=-Math.PI/2,dir=1,speed=START_SPEED,hw=START_HALF,score=0,phi=0,state='ready',dead=false,last=0;
    const norm=a=>{a%=TAU;return a<0?a+TAU:a};
    const diff=(a,b)=>{const d=norm(a-b);return d>Math.PI?TAU-d:d};
    const newTarget=()=>{phi=norm(th+dir*(1.2+rng()*3.6))};
    newTarget();
    function draw(){
      ctx.clearRect(0,0,320,320);
      ctx.lineWidth=18;ctx.lineCap='butt';
      ctx.beginPath();ctx.arc(C,C,R,0,TAU);ctx.strokeStyle='#eeeeee';ctx.stroke();
      ctx.beginPath();ctx.arc(C,C,R,phi-hw,phi+hw);ctx.strokeStyle=dead?'#c62828':'#1a1a1a';ctx.stroke();
      ctx.beginPath();ctx.arc(C+R*Math.cos(th),C+R*Math.sin(th),9,0,TAU);
      ctx.fillStyle=dead?'#c62828':'#2563eb';ctx.fill();ctx.lineWidth=3;ctx.strokeStyle='#ffffff';ctx.stroke();
      ctx.fillStyle='#1a1a1a';ctx.font='700 64px system-ui,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText(score,C,C);
    }
    function loop(t){
      if(!cv.isConnected)return;
      const dt=Math.min(.05,(t-last)/1000||0);last=t;
      if(state==='run'&&!dead)th=norm(th+dir*speed*dt);
      draw();
      requestAnimationFrame(loop);
    }
    function tap(){
      if(dead)return;
      if(state==='ready'){state='run';$('#st').textContent='Tap when the dot is on the bar.';return}
      if(diff(th,phi)<=hw+.04){
        score++;speed=Math.min(MAX_SPEED,speed+SPEED_UP);hw=Math.max(MIN_HALF,hw-SHRINK);
        dir=-dir;newTarget();
      }else{
        dead=true;$('#st').textContent='Jammed!';
        timer=setTimeout(end,900);
      }
    }
    cv.onpointerdown=e=>{e.preventDefault();tap()};
    lockKey=e=>{
      if(!cv.isConnected){document.removeEventListener('keydown',lockKey);lockKey=null;return}
      if(e.code==='Space'||e.key===' '){e.preventDefault();tap()}
    };
    document.addEventListener('keydown',lockKey);
    requestAnimationFrame(loop);
    function end(){
      finishGame('lock',score,()=>{
        const b=best('lock',score);
        stage.innerHTML=`<div class="center"><h1>Jammed!</h1><div class="score">${score}</div>
          <p class="muted">${score===1?'lock picked':'locks picked'} in a row. Your best: ${b}</p>
          <button id="again">Play again</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
        $('#again').onclick=lockGame;
      });
    }
  }
}

/* ---------- Tower Drop (Physics + Solo + Live 1v1) ---------- */
const DROP_W=420, DROP_H=520, DROP_U=22, PLAT_X=210, PLAT_Y=470, PLAT_W=180, PLAT_H=18;
const TETRO={
  I:{cells:[[0,0],[1,0],[2,0],[3,0]],color:'#0ea5e9'},
  O:{cells:[[0,0],[1,0],[0,1],[1,1]],color:'#eab308'},
  T:{cells:[[0,0],[1,0],[2,0],[1,1]],color:'#9333ea'},
  L:{cells:[[0,0],[1,0],[2,0],[2,1]],color:'#f97316'},
  J:{cells:[[0,0],[1,0],[2,0],[0,1]],color:'#2563eb'},
  S:{cells:[[1,0],[2,0],[0,1],[1,1]],color:'#16a34a'},
  Z:{cells:[[0,0],[1,0],[1,1],[2,1]],color:'#dc2626'}
};
const TETRO_KEYS=Object.keys(TETRO);

let matterPromise=null;
function loadMatter(){
  if(window.Matter)return Promise.resolve(window.Matter);
  if(!matterPromise){
    matterPromise=new Promise((res,rej)=>{
      const s=document.createElement('script');
      s.src='https://cdn.jsdelivr.net/npm/matter-js@0.20.0/build/matter.min.js';
      s.onload=()=>window.Matter?res(window.Matter):rej(new Error('Physics library failed to load.'));
      s.onerror=()=>rej(new Error('Could not load physics library.'));
      document.head.appendChild(s);
    });
  }
  return matterPromise;
}

function makeDropWorld(Matter,savedBodies){
  const engine=Matter.Engine.create({positionIterations:10,velocityIterations:8});
  engine.gravity.y=1.1;
  const plat=Matter.Bodies.rectangle(PLAT_X,PLAT_Y,PLAT_W,PLAT_H,{
    isStatic:true,friction:0.95,frictionStatic:1.0,restitution:0.02
  });
  Matter.World.add(engine.world,plat);
  const pieces=[];
  (savedBodies||[]).forEach(b=>{
    const body=makePieceBody(Matter,b.k,b.x,b.y,b.a);
    pieces.push(body);
    Matter.World.add(engine.world,body);
  });
  return{engine,plat,pieces};
}

function makePieceBody(Matter,kind,x,y,angle){
  const shape=TETRO[kind]||TETRO.T;
  const cx=shape.cells.reduce((s,c)=>s+c[0],0)/shape.cells.length;
  const cy=shape.cells.reduce((s,c)=>s+c[1],0)/shape.cells.length;
  const parts=shape.cells.map(([gx,gy])=>
    Matter.Bodies.rectangle(x+(gx-cx)*DROP_U,y+(gy-cy)*DROP_U,DROP_U,DROP_U)
  );
  const body=Matter.Body.create({
    parts,friction:0.85,frictionStatic:1.0,frictionAir:0.015,restitution:0.03,density:0.0025,slop:0.02
  });
  Matter.Body.setPosition(body,{x,y});
  Matter.Body.setAngle(body,angle||0);
  body.metaKind=kind;
  return body;
}

function getDropMetrics(pieces){
  let minY=PLAT_Y-PLAT_H/2;
  pieces.forEach(b=>{if(b.bounds.min.y<minY)minY=b.bounds.min.y});
  const spawnY=Math.min(110,minY-120);
  const targetCamY=Math.min(0,minY-220);
  return{minY,spawnY,targetCamY};
}

function hasFallen(pieces){
  return pieces.some(b=>b.position.y>505||b.position.x<-30||b.position.x>DROP_W+30);
}

function serializePieces(pieces){
  return pieces.map(b=>({k:b.metaKind,x:+b.position.x.toFixed(2),y:+b.position.y.toFixed(2),a:+b.angle.toFixed(4)}));
}

function drawDropCanvas(ctx,pieces,camY,aim){
  ctx.clearRect(0,0,DROP_W,DROP_H);
  ctx.save();
  ctx.translate(0,-camY);

  // Subtle drop-off danger line below platform
  ctx.strokeStyle='#e5e5e5';ctx.lineWidth=1;ctx.setLineDash([5,5]);
  ctx.beginPath();ctx.moveTo(0,505);ctx.lineTo(DROP_W,505);ctx.stroke();
  ctx.setLineDash([]);

  // Platform
  ctx.fillStyle='#1a1a1a';
  ctx.fillRect(PLAT_X-PLAT_W/2,PLAT_Y-PLAT_H/2,PLAT_W,PLAT_H);

  // Aiming piece + guide line
  if(aim){
    const shape=TETRO[aim.kind];
    const cx=shape.cells.reduce((s,c)=>s+c[0],0)/shape.cells.length;
    const cy=shape.cells.reduce((s,c)=>s+c[1],0)/shape.cells.length;
    ctx.strokeStyle='#d4d4d4';ctx.lineWidth=1;ctx.setLineDash([4,4]);
    ctx.beginPath();ctx.moveTo(aim.x,aim.y);ctx.lineTo(aim.x,PLAT_Y-PLAT_H/2);ctx.stroke();
    ctx.setLineDash([]);

    ctx.save();
    ctx.translate(aim.x,aim.y);
    ctx.rotate(aim.rot*Math.PI/2);
    shape.cells.forEach(([gx,gy])=>{
      const px=(gx-cx)*DROP_U-DROP_U/2, py=(gy-cy)*DROP_U-DROP_U/2;
      ctx.fillStyle=shape.color;ctx.fillRect(px,py,DROP_U,DROP_U);
      ctx.strokeStyle='#1a1a1a';ctx.lineWidth=1.5;ctx.strokeRect(px,py,DROP_U,DROP_U);
    });
    ctx.restore();
  }

  // Stacked pieces
  pieces.forEach(b=>{
    const color=(TETRO[b.metaKind]||TETRO.T).color;
    b.parts.slice(1).forEach(part=>{
      const v=part.vertices;
      ctx.beginPath();ctx.moveTo(v[0].x,v[0].y);
      for(let i=1;i<v.length;i++)ctx.lineTo(v[i].x,v[i].y);
      ctx.closePath();
      ctx.fillStyle=color;ctx.fill();
      ctx.strokeStyle='#1a1a1a';ctx.lineWidth=1.5;ctx.stroke();
    });
  });

  ctx.restore();
}

function bindDropControls(cv,getAim,onDrop){
  const moveBy=dx=>{const a=getAim();if(a)a.x=Math.max(60,Math.min(DROP_W-60,a.x+dx))};
  const rot=()=>{const a=getAim();if(a)a.rot=(a.rot+1)%4};
  let drag=false;
  const setFromPtr=e=>{
    const a=getAim();if(!a)return;
    const r=cv.getBoundingClientRect();
    a.x=Math.max(60,Math.min(DROP_W-60,(e.clientX-r.left)*(DROP_W/r.width)));
  };
  cv.onpointerdown=e=>{if(!getAim())return;drag=true;cv.setPointerCapture(e.pointerId);setFromPtr(e)};
  cv.onpointermove=e=>{if(drag)setFromPtr(e)};
  cv.onpointerup=()=>{drag=false};
  cv.onpointercancel=()=>{drag=false};

  dropKey=e=>{
    if(!cv.isConnected){document.removeEventListener('keydown',dropKey);dropKey=null;return}
    if(!getAim())return;
    if(e.code==='ArrowLeft'||e.key==='a'||e.key==='A'){e.preventDefault();moveBy(-14)}
    else if(e.code==='ArrowRight'||e.key==='d'||e.key==='D'){e.preventDefault();moveBy(14)}
    else if(e.code==='ArrowUp'||e.key==='w'||e.key==='W'||e.key==='r'||e.key==='R'){e.preventDefault();rot()}
    else if(e.code==='Space'||e.code==='ArrowDown'||e.key==='Enter'){e.preventDefault();onDrop()}
  };
  document.addEventListener('keydown',dropKey);
  return{moveBy,rot};
}

async function dropGame(){
  stage.innerHTML=`<h1>Tower Drop</h1>
    <p class="muted">Drop Tetris shapes onto the platform without making anything fall off. Slide with arrow keys or drag, rotate with Up/R, and drop with Space or the buttons below.</p>
    <button id="go">Play solo</button> <button class="alt" onclick="location.hash='live-drop'">Play live 1v1</button>`;
  $('#go').onclick=async()=>{
    stage.innerHTML=`<h1>Tower Drop</h1><p class="muted">Loading physics…</p>`;
    try{const M=await loadMatter();runSoloDrop(M)}catch(e){stage.innerHTML=`<h1>Error</h1><p class="muted">${esc(e.message)}</p><button onclick="location.hash=''">All games</button>`}
  };
}

function runSoloDrop(Matter){
  stage.innerHTML=`<p class="muted center" id="td-st">Stacked: 0</p>
    <canvas id="td-cv" width="${DROP_W}" height="${DROP_H}" style="display:block;width:100%;max-width:${DROP_W}px;margin:10px auto;border:1px solid var(--line);border-radius:10px;background:#fff;touch-action:none"></canvas>
    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
      <button id="td-l" class="alt" style="margin-top:0">◀</button>
      <button id="td-r" class="alt" style="margin-top:0">▶</button>
      <button id="td-rot" class="alt" style="margin-top:0">↻ Rotate</button>
      <button id="td-drop" style="margin-top:0">Drop</button>
    </div>`;
  const cv=$('#td-cv'),ctx=cv.getContext('2d');
  const world=makeDropWorld(Matter,[]);
  let score=0,camY=0,settling=false,stillFrames=0,dropSteps=0,dead=false;
  const pickKind=()=>TETRO_KEYS[Math.floor(Math.random()*TETRO_KEYS.length)];
  let aim={kind:pickKind(),x:PLAT_X,y:110,rot:0};

  function doDrop(){
    if(!aim||settling||dead)return;
    const b=makePieceBody(Matter,aim.kind,aim.x,aim.y,aim.rot*Math.PI/2);
    world.pieces.push(b);
    Matter.World.add(world.engine,b);
    aim=null;settling=true;stillFrames=0;dropSteps=0;
  }
  const ctrl=bindDropControls(cv,()=>aim,doDrop);
  $('#td-l').onclick=()=>ctrl.moveBy(-16);
  $('#td-r').onclick=()=>ctrl.moveBy(16);
  $('#td-rot').onclick=ctrl.rot;
  $('#td-drop').onclick=doDrop;

  function loop(){
    if(!cv.isConnected)return;
    const m=getDropMetrics(world.pieces);
    camY+=(m.targetCamY-camY)*0.12;
    if(settling&&!dead){
      Matter.Engine.update(world.engine,1000/60);
      dropSteps++;
      if(hasFallen(world.pieces)){
        dead=true;
        $('#td-st').textContent=`A block fell! Final score: ${score}`;
        timer=setTimeout(end,900);
      }else{
        const calm=world.pieces.every(b=>b.speed<0.18&&Math.abs(b.angularSpeed)<0.02);
        stillFrames=calm?stillFrames+1:0;
        if((dropSteps>40&&stillFrames>=25)||dropSteps>360){
          settling=false;score++;
          $('#td-st').textContent=`Stacked: ${score}`;
          const nm=getDropMetrics(world.pieces);
          aim={kind:pickKind(),x:PLAT_X,y:nm.spawnY,rot:0};
        }
      }
    }
    drawDropCanvas(ctx,world.pieces,camY,aim);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  function end(){
    if(dropKey){document.removeEventListener('keydown',dropKey);dropKey=null}
    const b=best('drop',score);
    stage.innerHTML=`<div class="center"><h1>Tower Toppled!</h1><div class="score">${score}</div>
      <p class="muted">${score===1?'shape':'shapes'} stacked. Your best: ${b}</p>
      <button id="again">Play again</button> <button class="alt" onclick="location.hash='live-drop'">Play live 1v1</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
    $('#again').onclick=()=>runSoloDrop(Matter);
  }
}

/* ---------- Live 1v1 Tower Drop ---------- */
async function liveDropHub(){
  if(!sbReady()){
    stage.innerHTML=`<h1>Live Tower Drop</h1><p class="muted">Add your Supabase keys to <code>game.js</code> first.</p><button class="alt" onclick="location.hash=''">All games</button>`;
    return;
  }
  const s=getSess();
  if(!s){renderAuth('live-drop');return}
  stage.innerHTML=`<h1>Live Tower Drop</h1><p class="muted">Loading…</p>`;
  try{
    const me=await rpc('get_me');
    if(me.active_live){
      const m=await rpc('get_live_drop',{p_match_id:me.active_live.id});
      if(m.status==='waiting')renderLiveWaiting(m);
      else if(m.status==='active'){const M=await loadMatter();renderLivePlay(M,m)}
      else liveDropHub();
      return;
    }
    renderLiveLobby(me);
  }catch(e){
    setSess(null);
    renderAuth('live-drop',e.message);
  }
}

function renderLiveLobby(me){
  stage.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
      <h1 style="margin:0">Live Tower Drop</h1>
      <div><strong>${esc(me.username)}</strong> · <strong>${me.tokens} tokens</strong></div>
    </div>
    <p class="muted" style="margin-top:10px">Take turns live dropping Tetris shapes onto the same platform. If any shape falls off on your turn, you lose. 30-second turn timer—if time runs out, your piece auto-drops right where it is.</p>
    <div style="border:1px solid var(--line);border-radius:10px;padding:18px;margin:16px 0">
      <label for="ld-stake"><strong>Stake</strong></label><br>
      <select id="ld-stake" style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;margin:6px 0 12px">
        <option value="0">Free (0 tokens)</option>
        <option value="10">10 tokens</option>
        <option value="50" selected>50 tokens</option>
        <option value="100">100 tokens</option>
      </select>
      <p id="ld-err" style="color:#c62828;margin:4px 0"></p>
      <button id="ld-find" style="margin-top:4px">Find live opponent</button>
    </div>
    <button class="alt" onclick="location.hash='drop'">Play solo</button>
    <button class="alt" onclick="location.hash='versus'">Quick Match</button>
    <button class="alt" onclick="location.hash=''">All games</button>`;
  $('#ld-find').onclick=async()=>{
    const btn=$('#ld-find');btn.disabled=true;btn.textContent='Searching…';$('#ld-err').textContent='';
    try{
      await loadMatter();
      const m=await rpc('find_or_create_live_drop',{p_stake:+$('#ld-stake').value});
      if(m.status==='waiting')renderLiveWaiting(m);
      else renderLivePlay(window.Matter,m);
    }catch(e){$('#ld-err').textContent=e.message;btn.disabled=false;btn.textContent='Find live opponent'}
  };
}

function renderLiveWaiting(m){
  clearAllTimers();
  stage.innerHTML=`<div class="center">
    <h1>Waiting for Opponent…</h1>
    <p class="muted">You created a live Tower Drop match (stake: ${m.stake} tokens). Keep this page open—the game starts the instant another player joins.</p>
    <p class="muted">Shapes already on board: ${(m.board_state||[]).length}</p>
    <button id="lw-can" class="alt">Cancel & refund</button>
  </div>`;
  $('#lw-can').onclick=async()=>{
    clearAllTimers();
    try{await rpc('cancel_live_drop',{p_match_id:m.id});liveDropHub()}catch(e){alert(e.message)}
  };
  livePoll=setInterval(async()=>{
    if(!$('#lw-can')){clearAllTimers();return}
    try{
      const nm=await rpc('get_live_drop',{p_match_id:m.id});
      if(nm.status==='active'){
        clearAllTimers();
        const M=await loadMatter();
        renderLivePlay(M,nm);
      }else if(nm.status!=='waiting'){
        clearAllTimers();
        liveDropHub();
      }
    }catch(e){}
  },1200);
}

function renderLivePlay(Matter,initMatch){
  clearAllTimers();
  let m=initMatch, world=makeDropWorld(Matter,m.board_state), camY=0;
  let settling=false, stillFrames=0, dropSteps=0, submitting=false, autoDropped=false;
  let aim=null, turnStartClientMs=Date.now()-(m.turn_elapsed_sec||0)*1000;

  stage.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px">
      <strong>${esc(m.p1_username)} vs ${esc(m.p2_username)}</strong>
      <span>Stake: ${m.stake} · <strong id="ld-tmr">30s</strong></span>
    </div>
    <p class="center" id="ld-msg" style="margin:8px 0"><strong>&nbsp;</strong></p>
    <canvas id="ld-cv" width="${DROP_W}" height="${DROP_H}" style="display:block;width:100%;max-width:${DROP_W}px;margin:8px auto;border:1px solid var(--line);border-radius:10px;background:#fff;touch-action:none"></canvas>
    <div id="ld-ctrls" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
      <button id="ld-l" class="alt" style="margin-top:0">◀</button>
      <button id="ld-r" class="alt" style="margin-top:0">▶</button>
      <button id="ld-rot" class="alt" style="margin-top:0">↻ Rotate</button>
      <button id="ld-drop" style="margin-top:0">Drop</button>
    </div>
    <div class="center" style="margin-top:10px">
      <button id="ld-claim" class="alt" hidden style="margin-top:0">Opponent disconnected — Claim win</button>
      <button id="ld-forfeit" class="alt" style="margin-top:0">Forfeit</button>
    </div>`;

  const cv=$('#ld-cv'),ctx=cv.getContext('2d');
  const isMyTurn=()=>m.status==='active'&&m.turn_role===m.you_are;
  const oppName=()=>m.you_are==='p1'?m.p2_username:m.p1_username;

  function syncTurnUi(){
    const mine=isMyTurn();
    $('#ld-ctrls').style.opacity=mine&&!settling?'1':'0.4';
    if(mine){
      if(!aim&&!settling&&!submitting){
        const mt=getDropMetrics(world.pieces);
        aim={kind:m.next_piece,x:PLAT_X,y:mt.spawnY,rot:0};
        autoDropped=false;
      }
      $('#ld-msg').innerHTML=`<strong>Your turn!</strong> Place the ${m.next_piece} shape (${world.pieces.length} stacked).`;
    }else{
      aim=null;
      $('#ld-msg').innerHTML=`<strong>${esc(oppName())}'s turn…</strong> (${world.pieces.length} stacked)`;
    }
  }
  syncTurnUi();

  function triggerDrop(){
    if(!isMyTurn()||!aim||settling||submitting)return;
    const mv={kind:aim.kind,aimX:+aim.x.toFixed(1),rot:aim.rot,by:m.you_are};
    const b=makePieceBody(Matter,aim.kind,aim.x,aim.y,aim.rot*Math.PI/2);
    world.pieces.push(b);
    Matter.World.add(world.engine,b);
    aim=null;settling=true;stillFrames=0;dropSteps=0;
    $('#ld-ctrls').style.opacity='0.4';
    $('#ld-msg').innerHTML=`<strong>Dropping…</strong>`;
    cv._pendingMove=mv;
  }

  const ctrl=bindDropControls(cv,()=>isMyTurn()&&!settling&&!submitting?aim:null,triggerDrop);
  $('#ld-l').onclick=()=>{if(isMyTurn())ctrl.moveBy(-16)};
  $('#ld-r').onclick=()=>{if(isMyTurn())ctrl.moveBy(16)};
  $('#ld-rot').onclick=()=>{if(isMyTurn())ctrl.rot()};
  $('#ld-drop').onclick=triggerDrop;

  $('#ld-forfeit').onclick=async()=>{
    if(!confirm('Forfeit this live match to your opponent?'))return;
    clearAllTimers();
    try{await rpc('cancel_live_drop',{p_match_id:m.id});liveDropHub()}catch(e){alert(e.message)}
  };

  $('#ld-claim').onclick=async()=>{
    try{
      const nm=await rpc('claim_live_drop_timeout',{p_match_id:m.id});
      clearAllTimers();renderLiveResult(nm);
    }catch(e){alert(e.message)}
  };

  async function sendTurnResult(fell){
    submitting=true;
    $('#ld-msg').innerHTML=`<strong>${fell?'A piece fell!':'Settled.'} Sending move…</strong>`;
    try{
      const nm=await rpc('submit_live_drop_move',{
        p_match_id:m.id,
        p_turn_num:m.turn_num,
        p_bodies:serializePieces(world.pieces),
        p_last_move:cv._pendingMove||{},
        p_fell:fell
      });
      m=nm;settling=false;submitting=false;
      if(m.status==='done'){clearAllTimers();renderLiveResult(m);return}
      turnStartClientMs=Date.now()-(m.turn_elapsed_sec||0)*1000;
      syncTurnUi();
    }catch(e){
      submitting=false;settling=false;
      alert(e.message);
    }
  }

  // 30-second countdown: auto-drops at 0 if it's your turn; shows disconnect claim after 42s if waiting
  liveClock=setInterval(()=>{
    if(!cv.isConnected){clearAllTimers();return}
    const elapsed=(Date.now()-turnStartClientMs)/1000;
    const rem=Math.max(0,Math.ceil(30-elapsed));
    $('#ld-tmr').textContent=rem+'s';
    if(isMyTurn()&&!settling&&!submitting&&elapsed>=30&&!autoDropped){
      autoDropped=true;
      triggerDrop();
    }
    $('#ld-claim').hidden=isMyTurn()||elapsed<42;
  },250);

  // Poll opponent moves while waiting
  livePoll=setInterval(async()=>{
    if(!cv.isConnected){clearAllTimers();return}
    if(isMyTurn()||settling||submitting)return;
    try{
      const nm=await rpc('get_live_drop',{p_match_id:m.id});
      if(!cv.isConnected)return;
      if(nm.status==='done'||nm.status==='cancelled'){
        clearAllTimers();
        world=makeDropWorld(Matter,nm.board_state);
        renderLiveResult(nm);
        return;
      }
      if(nm.turn_num!==m.turn_num){
        m=nm;
        world=makeDropWorld(Matter,m.board_state);
        turnStartClientMs=Date.now()-(m.turn_elapsed_sec||0)*1000;
        syncTurnUi();
      }
    }catch(e){}
  },900);

  function loop(){
    if(!cv.isConnected)return;
    const mt=getDropMetrics(world.pieces);
    camY+=(mt.targetCamY-camY)*0.12;
    if(settling&&!submitting){
      Matter.Engine.update(world.engine,1000/60);
      dropSteps++;
      if(hasFallen(world.pieces)){
        sendTurnResult(true);
      }else{
        const calm=world.pieces.every(b=>b.speed<0.18&&Math.abs(b.angularSpeed)<0.02);
        stillFrames=calm?stillFrames+1:0;
        if((dropSteps>40&&stillFrames>=25)||dropSteps>360){
          sendTurnResult(false);
        }
      }
    }
    drawDropCanvas(ctx,world.pieces,camY,aim);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

function renderLiveResult(m){
  clearAllTimers();
  const meId=m.you_are==='p1'?m.p1_id:m.p2_id;
  const opp=m.you_are==='p1'?m.p2_username:m.p1_username;
  if(m.status==='cancelled'){
    stage.innerHTML=`<div class="center"><h1>Match Cancelled</h1><p class="muted">Stakes were refunded.</p>
      <button onclick="location.hash='live-drop'">Back to Live Tower Drop</button> <button class="alt" onclick="location.hash=''">All games</button></div>`;
    return;
  }
  const won=m.winner_id===meId;
  const why=m.winner_reason==='fell'?(won?`${esc(opp)} knocked a piece off the platform!`:'A piece fell off on your turn.')
    :m.winner_reason==='forfeit'?(won?`${esc(opp)} forfeited.`:'You forfeited.')
    :(won?`${esc(opp)} disconnected past the turn limit.`:'You timed out disconnected.');
  stage.innerHTML=`<div class="center">
    <h1>${won?'You Win!':'You Lost'}</h1>
    <div class="score">${won?`+${m.stake*2}`:`-${m.stake}`} tokens</div>
    <p class="muted">${why} (${(m.board_state||[]).length} shapes stacked)</p>
    <button onclick="location.hash='live-drop'">Play again</button> <button class="alt" onclick="location.hash=''">All games</button>
  </div>`;
}

initMenuMatchBox();
route();
