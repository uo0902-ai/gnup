// 계남중 파일업다운 - 학교 노트북용 PeerJS 연결 중계 서버
// 파일과 메시지는 이 서버를 거치지 않고 기기끼리 직접 오갑니다. 이 서버는 '서로 찾기'만 도와줍니다.
// v3.23: 상태 화면 보강 (현재 접속 대수, 방별 방장, 최근 1분 새 접속, 최근 기록)
// v3.24: 끊어진 옛 방장 ID를 더 빨리 풀도록 alive_timeout 단축 (기본 60초 → 30초)
// v4.3: 검은 창 대신 브라우저 상태 화면(http://localhost:포트+1) 자동 열기 · 실시간 방 목록(방장 이름·인원) · [방 끄기]
const os = require('os');
const http = require('http');
const { exec } = require('child_process');
const { PeerServer } = require('peer');

const PORT = parseInt(process.env.PORT || '9000', 10);
const DASH_PORT = parseInt(process.env.DASH_PORT || String(PORT + 1), 10);   // v4.3: 상태 화면 포트 (앱의 방장이 방 정보를 알려 주는 포트이기도 함)
const ROOM_STALE_MS = 20000;   // 방장 앱이 20초 넘게 안 알려 오면 방이 없어진 것으로 봄
// 기기가 신호를 30초 넘게 안 보내면 '죽은 접속'으로 보고 ID를 풀어 줍니다. (PeerJS 기본값은 60초)
// 너무 짧으면 화면이 꺼진 기기가 잘못 끊길 수 있으니 시험 후 조정하세요. 예) set ALIVE_TIMEOUT=20000
const ALIVE_TIMEOUT = Math.max(10000, parseInt(process.env.ALIVE_TIMEOUT || '30000', 10));
const HOST_ID_RE = /^gyenam-ms-room2-(\d{5})-host$/;               // 방장 노드 ID (방 코드가 들어 있음)

const server = PeerServer({
  port: PORT,
  path: '/',
  key: 'peerjs',
  concurrent_limit: 5000,
  alive_timeout: ALIVE_TIMEOUT,
  allow_discovery: false,
  corsOptions: { origin: true }
});

const startedAt = Date.now();
const clients = new Map();      // id -> { since, room|null }
const recentConnects = [];      // 새 접속 시각(ms) 목록 (최근 1분 계산용)
const events = [];              // 최근 기록
let peak = 0;
let totalConnects = 0;
let lastError = '';

function hhmmss(t) { return new Date(t || Date.now()).toTimeString().split(' ')[0]; }
function dur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}
function addEvent(msg) {
  events.push(`[${hhmmss()}] ${msg}`);
  while (events.length > 30) events.shift();
  console.log(events[events.length - 1]);
  if (typeof pushState === 'function') pushState();
}
function describe(id) {
  const m = HOST_ID_RE.exec(id);
  return m ? `방장 #${m[1]}` : `게스트 ${String(id).slice(0, 8)}`;
}

server.on('connection', (client) => {
  const id = client.getId();
  const m = HOST_ID_RE.exec(id);
  clients.set(id, { since: Date.now(), room: m ? m[1] : null });
  totalConnects++;
  recentConnects.push(Date.now());
  if (clients.size > peak) peak = clients.size;
  addEvent(`접속 +1  ${describe(id)}`);
});
server.on('disconnect', (client) => {
  const id = client.getId();
  clients.delete(id);
  addEvent(`퇴장 -1  ${describe(id)}`);
});
server.on('error', (e) => {
  lastError = (e && e.message) ? e.message : String(e);
  addEvent('서버 오류: ' + lastError);
});

// ===== v4.3: 방장 앱이 알려 주는 방 정보 (방 코드 -> 방장 이름, 인원) =====
const rooms = new Map();        // room -> { nick, count, ver, since, lastSeen, closePending }
const closedRecently = new Map(); // room -> 종료 명령을 전한 시각 (직후 보고로 방이 되살아나 보이는 것 방지)

function cleanRooms() {
  const now = Date.now();
  for (const [r, v] of rooms) {
    if (now - v.lastSeen > ROOM_STALE_MS) { rooms.delete(r); addEvent(`방 #${r} 닫힘 (방장 신호 없음)`); }
  }
  for (const [r, t] of closedRecently) if (now - t > 10000) closedRecently.delete(r);
}

function snapshot() {
  cleanRooms();
  const now = Date.now();
  const hostRooms = new Map();
  for (const [, c] of clients) if (c.room) hostRooms.set(c.room, c.since);
  const list = [];
  const seen = new Set();
  for (const [r, v] of rooms) {
    seen.add(r);
    list.push({ room: r, nick: v.nick, count: v.count, ver: v.ver, upMs: now - v.since, known: true, closePending: !!v.closePending });
  }
  for (const [r, since] of hostRooms) {
    if (!seen.has(r) && !closedRecently.has(r)) list.push({ room: r, nick: '', count: 0, ver: '', upMs: now - since, known: false, closePending: false });
  }
  list.sort((a, b) => a.room.localeCompare(b.room));
  const hosts = [...clients.values()].filter(c => c.room).length;
  return {
    now, startedAt, port: PORT, dashPort: DASH_PORT, aliveSec: Math.round(ALIVE_TIMEOUT / 1000),
    addresses: addressList(),
    clients: clients.size, hosts, guests: clients.size - hosts, peak,
    recent1m: recentConnects.filter(t => now - t <= 60000).length, total: totalConnects,
    rooms: list, events: events.slice(), lastError
  };
}

function addressList() {
  const out = [];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((name) => {
    (ifs[name] || []).filter(a => a.family === 'IPv4' && !a.internal).forEach(a => out.push({ ip: a.address, name }));
  });
  return out;
}

const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>계남중 파일업다운 · 노트북 서버</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:"Malgun Gothic","Apple SD Gothic Neo",system-ui,sans-serif;background:#f1f5f9;color:#0f172a}
header{background:#1e293b;color:#fff;padding:14px 22px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header h1{font-size:18px;margin:0;font-weight:800}
.live{font-size:12px;font-weight:700;padding:3px 10px;border-radius:99px;background:#16a34a}.live.off{background:#dc2626}
main{max-width:1000px;margin:18px auto;padding:0 16px;display:grid;gap:16px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px 18px;box-shadow:0 1px 2px #0001}
.card h2{font-size:14px;margin:0 0 10px;color:#334155}
.stats{display:flex;gap:12px;flex-wrap:wrap}.stat{flex:1;min-width:130px;background:#f8fafc;border-radius:12px;padding:10px 14px}
.stat b{display:block;font-size:24px}.stat span{font-size:12px;color:#64748b}
.ip{font-size:15px;font-weight:800;color:#4338ca}.small{font-size:12px;color:#64748b}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:9px 8px;text-align:left;border-bottom:1px solid #e2e8f0}
th{font-size:12px;color:#64748b;font-weight:700}td.num{font-variant-numeric:tabular-nums}
.code{font-weight:800;color:#4338ca}.nick{font-weight:700}
button.kill{background:#dc2626;color:#fff;border:0;border-radius:10px;padding:6px 12px;font-weight:700;cursor:pointer}
button.kill:hover{background:#b91c1c}button.kill:disabled{background:#cbd5e1;color:#64748b;cursor:not-allowed}
.empty{color:#94a3b8;padding:14px 4px}.ev{font-family:Consolas,monospace;font-size:13px;line-height:1.7;color:#334155}
.warn{color:#b45309;font-size:12px}
</style></head><body>
<header><h1>계남중 파일업다운 · 노트북 서버</h1><span id="live" class="live off">연결 끊김</span><span id="up" class="small" style="color:#cbd5e1"></span></header>
<main>
<div class="card"><h2>앱 [교사 설정]에 입력할 IP 주소 (학교 와이파이/학내망 주소) · 포트 <span id="port"></span></h2><div id="ips"></div></div>
<div class="card"><div class="stats">
<div class="stat"><b id="s-clients">0</b><span>현재 접속 (대)</span></div>
<div class="stat"><b id="s-rooms">0</b><span>열려 있는 방 (개)</span></div>
<div class="stat"><b id="s-people">0</b><span>방에 있는 사람 (명)</span></div>
<div class="stat"><b id="s-peak">0</b><span>최고 접속 (대)</span></div>
<div class="stat"><b id="s-recent">0</b><span>최근 1분 새 접속</span></div></div></div>
<div class="card"><h2>방 현황</h2><div id="rooms"></div><div class="small" style="margin-top:8px">[방 끄기]를 누르면 그 방의 모든 기기가 방에서 나가 첫 화면으로 돌아갑니다. 다시 코드를 입력하면 새로 들어올 수 있습니다.</div></div>
<div class="card"><h2>최근 기록</h2><div id="ev" class="ev"></div></div>
</main>
<script>
const $=id=>document.getElementById(id);
function dur(ms){const s=Math.max(0,Math.floor(ms/1000));if(s<60)return s+'초';const m=Math.floor(s/60);if(m<60)return m+'분';return Math.floor(m/60)+'시간 '+(m%60)+'분'}
function esc(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function draw(d){
  $('port').textContent=d.port;
  $('ips').innerHTML=d.addresses.length?d.addresses.map(a=>'<div class="ip">'+esc(a.ip)+' <span class="small">('+esc(a.name)+')</span></div>').join(''):'<div class="empty">IP 주소를 찾지 못했습니다. 와이파이 연결을 확인하세요.</div>';
  $('up').textContent='켜진 지 '+dur(d.now-d.startedAt)+' · 끊김 판정 '+d.aliveSec+'초';
  $('s-clients').textContent=d.clients;$('s-rooms').textContent=d.rooms.length;
  $('s-people').textContent=d.rooms.reduce((a,r)=>a+(r.count||0),0);$('s-peak').textContent=d.peak;$('s-recent').textContent=d.recent1m;
  if(!d.rooms.length){$('rooms').innerHTML='<div class="empty">열려 있는 방이 없습니다.</div>'}
  else{$('rooms').innerHTML='<table><tr><th>방 코드</th><th>방장</th><th>인원</th><th>열린 지</th><th></th></tr>'+d.rooms.map(r=>
   '<tr><td class="code">#'+esc(r.room)+'</td><td class="nick">'+(r.known?esc(r.nick||'(이름 없음)'):'<span class="warn">정보 없음 (앱 v4.3 미만)</span>')+'</td><td class="num">'+(r.known?r.count+'명':'-')+'</td><td>'+dur(r.upMs)+'</td><td style="text-align:right">'+
   '<button class="kill" '+(r.known&&!r.closePending?'':'disabled')+' onclick="kill(\\''+esc(r.room)+'\\')">'+(r.closePending?'종료 중...':'방 끄기')+'</button></td></tr>').join('')+'</table>'}
  $('ev').innerHTML=d.events.length?d.events.slice().reverse().map(e=>'<div>'+esc(e)+'</div>').join(''):'<div class="empty">(아직 없음)</div>';
}
async function kill(room){
  if(!confirm('방 #'+room+' 을(를) 끌까요?\\n이 방의 모든 기기가 방에서 나가게 됩니다.'))return;
  try{const r=await fetch('/api/close',{method:'POST',headers:{'X-Gnup':'1','Content-Type':'application/json'},body:JSON.stringify({room})});const j=await r.json();if(!j.ok)alert('실패: '+(j.error||''))}catch(e){alert('서버에 연결하지 못했습니다')}
}
let es;function connect(){es=new EventSource('/api/stream');es.onmessage=e=>{$('live').textContent='실시간 연결됨';$('live').className='live';draw(JSON.parse(e.data))};es.onerror=()=>{$('live').textContent='연결 끊김';$('live').className='live off'}}
connect();
</script></body></html>`;

function isLoopback(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function hostOk(req) {
  const h = String(req.headers.host || '').toLowerCase();
  return h === `localhost:${DASH_PORT}` || h === `127.0.0.1:${DASH_PORT}` || h === `[::1]:${DASH_PORT}`;
}
function json(res, code, obj, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}));
  res.end(JSON.stringify(obj));
}
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' };
const sseClients = new Set();
function pushState() {
  if (!sseClients.size) return;
  const data = 'data: ' + JSON.stringify(snapshot()) + '\n\n';
  sseClients.forEach(r => { try { r.write(data); } catch (e) {} });
}

const dash = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  // 1) 방장 앱이 방 정보를 알려 오는 곳 (같은 와이파이의 기기에서 접근)
  if (url === '/gnup/report') {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (req.method !== 'POST') return json(res, 405, { ok: false }, CORS);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 2000) req.destroy(); });
    req.on('end', () => {
      let o = null;
      try { o = JSON.parse(body); } catch (e) {}
      const room = o && String(o.room || '');
      if (!o || !/^\d{5}$/.test(room)) return json(res, 400, { ok: false }, CORS);
      if (closedRecently.has(room)) return json(res, 200, { ok: true, close: false }, CORS);
      const now = Date.now();
      let v = rooms.get(room);
      const nick = String(o.nick || '').slice(0, 30);
      const count = Math.max(1, Math.min(999, parseInt(o.count, 10) || 1));
      if (!v) { v = { nick, count, ver: String(o.ver || '').slice(0, 12), since: now, lastSeen: now, closePending: false }; rooms.set(room, v); addEvent(`방 #${room} 열림 · 방장 ${nick || '(이름 없음)'}`); }
      else { v.nick = nick; v.count = count; v.ver = String(o.ver || '').slice(0, 12); v.lastSeen = now; }
      let close = false;
      if (v.closePending) {
        close = true; rooms.delete(room); closedRecently.set(room, now);
        addEvent(`방 #${room} 종료 명령 전달 (방장 ${nick || '(이름 없음)'}, ${count}명)`);
      }
      json(res, 200, { ok: true, close }, CORS);
      pushState();
    });
    return;
  }
  // 2) 이 노트북에서만: 상태 화면과 방 끄기
  if (!isLoopback(req) || !hostOk(req)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('이 화면은 서버 노트북에서만 볼 수 있습니다.'); }
  if (req.method === 'GET' && (url === '/' || url === '/index.html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(PAGE); }
  if (req.method === 'GET' && url === '/api/state') return json(res, 200, snapshot());
  if (req.method === 'GET' && url === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\ndata: ' + JSON.stringify(snapshot()) + '\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }
  if (req.method === 'POST' && url === '/api/close') {
    const origin = req.headers.origin;
    if (req.headers['x-gnup'] !== '1' || (origin && origin !== `http://localhost:${DASH_PORT}` && origin !== `http://127.0.0.1:${DASH_PORT}`)) return json(res, 403, { ok: false, error: '허용되지 않은 요청' });
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1000) req.destroy(); });
    req.on('end', () => {
      let o = null; try { o = JSON.parse(body); } catch (e) {}
      const room = o && String(o.room || '');
      const v = room && rooms.get(room);
      if (!v) return json(res, 404, { ok: false, error: '그 방이 목록에 없습니다 (앱 v4.3 미만이거나 이미 닫힘)' });
      v.closePending = true;
      addEvent(`방 #${room} 끄기 요청 (방장 앱이 5초 안에 받아 갑니다)`);
      json(res, 200, { ok: true });
      pushState();
    });
    return;
  }
  json(res, 404, { ok: false });
});
dash.on('error', (e) => { addEvent('상태 화면 서버 오류: ' + (e && e.message ? e.message : e)); console.log('※ 상태 화면 포트 ' + DASH_PORT + ' 을(를) 열지 못했습니다: ' + (e && e.message ? e.message : e)); });

function openBrowser(url) {
  if (process.env.NO_BROWSER === '1') return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

dash.listen(DASH_PORT, () => {
  const url = `http://localhost:${DASH_PORT}`;
  console.log('==================================================');
  console.log(' 계남중 파일업다운 · 노트북 서버가 켜졌습니다');
  console.log(` 연결 포트 ${PORT}  ·  상태 화면 ${url}  (잠시 뒤 브라우저가 자동으로 열립니다)`);
  addressList().forEach(a => console.log(`   앱에 입력할 IP: ${a.ip}  (${a.name})`));
  console.log(' ※ 이 검은 창을 닫으면 서버가 꺼집니다. 최소화해서 두세요.');
  console.log('==================================================');
  openBrowser(url);
});

addEvent('서버가 켜졌습니다');
setInterval(() => { pushState(); }, 2000);   // 상태 화면 실시간 갱신(시간 흐름 반영)

process.on('uncaughtException', (e) => addEvent('예외(계속 실행): ' + (e && e.message ? e.message : e)));
process.on('unhandledRejection', (e) => addEvent('예외(계속 실행): ' + (e && e.message ? e.message : e)));
