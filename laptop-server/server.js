// 계남중 파일업다운 - 학교 노트북용 PeerJS 연결 중계 서버
// 파일과 메시지는 이 서버를 거치지 않고 기기끼리 직접 오갑니다. 이 서버는 '서로 찾기'만 도와줍니다.
// v3.23: 상태 화면 보강 (현재 접속 대수, 방별 방장, 최근 1분 새 접속, 최근 기록)
// v3.24: 끊어진 옛 방장 ID를 더 빨리 풀도록 alive_timeout 단축 (기본 60초 → 30초)
// v5.0: 학생 소통 (전체 공지 · 질문받기/답변 · 질문함) · 트레이 아이콘 실행 지원
// v4.3: 검은 창 대신 브라우저 상태 화면(http://localhost:포트+1) 자동 열기 · 실시간 방 목록(방장 이름·인원) · [방 끄기]
// v5.6: 공지 예약 (시간을 정해 두면 서버가 그 시간에 학생들에게 공지를 보냅니다 · scheduled-notices.json 에 저장)
const os = require('os');
const fs = require('fs');
const path = require('path');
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
  cleanThreads();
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
    rooms: list, events: events.slice(), lastError,
    accept: acceptQ,
    notices: notices.slice(-10).reverse().map(n => ({ at: n.at, text: n.text, mode: n.mode })),
    sched: sched.map(x => ({ id: x.id, text: x.text, mode: x.mode, at: x.at })),
    threads: threadList(),
    pendingQ: pendingCount()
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


// ===== v5.0: 학생 소통 (공지 · 질문 · 답변) — 모두 메모리에만 보관 (서버를 끄면 사라짐) =====
const KEEP_MS = 2 * 60 * 60 * 1000;      // 질문·답변은 2시간 보관
const Q_MAX_CHARS = 200;                 // 질문 글자 수 제한
const Q_GAP_MS = 10000;                  // 같은 기기 질문 간격 10초
const ANSWER_MAX = 500, NOTICE_MAX = 300;
const DEV_RE = /^[A-Za-z0-9_\-]{4,64}$/;
let acceptQ = false;                     // 질문 받기 (켜져 있어야 학생이 질문 가능)
let noticeSeq = 0, msgSeq = 0;
const notices = [];                      // { seq, id, text, mode:'popup'|'toast', at }
const threads = new Map();               // deviceId -> { dev, nick, room, ip, lastAt, unread, msgs:[{id,k:'q'|'a',text,at,nick,delivered}] }
const lastAsk = new Map();               // deviceId -> 마지막 질문 시각

function clientIp(req) { return String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''); }
function cleanThreads() {
  const now = Date.now();
  for (const [dev, t] of threads) {
    t.msgs = t.msgs.filter(m => now - m.at <= KEEP_MS);
    if (!t.msgs.length) { threads.delete(dev); continue; }
    t.lastAt = t.msgs[t.msgs.length - 1].at;
    if (t.unread > t.msgs.filter(m => m.k === 'q').length) t.unread = t.msgs.filter(m => m.k === 'q').length;
  }
  for (const [dev, ts] of lastAsk) if (now - ts > 60000) lastAsk.delete(dev);
}
function lastQuestionText(t, beforeIdx) {
  for (let i = beforeIdx - 1; i >= 0; i--) if (t.msgs[i].k === 'q') return t.msgs[i].text;
  return '';
}
// 학생 앱이 이미 받은 공지 위치(after)와 서버 식별값(epoch)을 알려 오면, 새 공지만 골라 줍니다.
function noticesFor(o) {
  const now = Date.now();
  const same = o && String(o.epoch) === String(startedAt);
  const after = same ? (parseInt(o.after, 10) || 0) : 0;
  let maxAge = Math.min(3600, parseInt(o && o.maxAge, 10) || 0);
  if (!same && !maxAge) maxAge = 900;          // 서버가 새로 켜졌으면 15분 이내 것만
  return notices.filter(n => n.seq > after && (!maxAge || now - n.at <= maxAge * 1000)).slice(-5)
    .map(n => ({ seq: n.seq, id: n.id, text: n.text, mode: n.mode, at: n.at }));
}
function commState(o) {
  return { accept: acceptQ, epoch: String(startedAt), latest: noticeSeq, notices: noticesFor(o) };
}
// 공지 한 건을 학생 앱이 받아 가도록 올림 (바로 보내기·예약 발송 공통)
function publishNotice(text, mode) {
  const n = { seq: ++noticeSeq, id: String(startedAt) + '-' + noticeSeq, text, mode, at: Date.now() };
  notices.push(n);
  while (notices.length > 50) notices.shift();
  return n;
}

// ===== v5.6: 공지 예약 — 개수 제한 없음, 파일에 저장해 서버를 껐다 켜도 남음 =====
const SCHED_FILE = path.join(__dirname, 'scheduled-notices.json');
let schedSeq = 0;
const sched = [];                        // { id, text, mode, at(보낼 시각, ms) }
function sortSched() { sched.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)); }
function saveSched() {
  try {
    fs.writeFileSync(SCHED_FILE + '.tmp', JSON.stringify(sched.map(x => ({ text: x.text, mode: x.mode, at: x.at }))), 'utf8');
    fs.renameSync(SCHED_FILE + '.tmp', SCHED_FILE);
  } catch (e) { addEvent('예약 목록 저장 실패: ' + (e && e.message ? e.message : e)); }
}
function loadSched() {
  try {
    const a = JSON.parse(fs.readFileSync(SCHED_FILE, 'utf8'));
    if (Array.isArray(a)) a.forEach(x => {
      const text = cleanText(x && x.text, NOTICE_MAX), at = Number(x && x.at);
      if (text && isFinite(at)) sched.push({ id: 's' + (++schedSeq), text, mode: x.mode === 'toast' ? 'toast' : 'popup', at });
    });
    sortSched();
    const late = sched.filter(x => Date.now() - x.at > SCHED_GRACE_MS).length;
    if (sched.length) addEvent('예약 공지 ' + sched.length + '건 불러옴' + (late ? ' (시간이 많이 지난 ' + late + '건은 보내지 않고 목록에 남겨 둠)' : ''));
  } catch (e) { /* 파일이 없으면 예약 없음 */ }
}
const SCHED_GRACE_MS = 10 * 60 * 1000;   // 시간이 지나고 10분 안에 서버가 확인하면 보냄 (노트북이 잠들었다 깬 경우 등). 더 지났으면 목록에 남겨 두고 보내지 않음
function schedFire() {
  const now = Date.now();
  let changed = false;
  for (let i = 0; i < sched.length; i++) {
    const x = sched[i];
    if (x.at > now || now - x.at > SCHED_GRACE_MS) continue;
    publishNotice(x.text, x.mode);
    addEvent('예약 공지 전송 (' + (x.mode === 'toast' ? '토스트' : '팝업') + ')');
    sched.splice(i--, 1); changed = true;
  }
  if (changed) { saveSched(); pushState(); }
}

const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>계남중 파일업다운 · 노트북 서버</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:"Malgun Gothic","Apple SD Gothic Neo",system-ui,sans-serif;background:#f1f5f9;color:#0f172a}
button,textarea{font-family:inherit}
header{background:#1e293b;color:#fff;padding:14px 22px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header h1{font-size:18px;margin:0;font-weight:800}
.live{font-size:12px;font-weight:700;padding:3px 10px;border-radius:99px;background:#16a34a}.live.off{background:#dc2626}
main{max-width:1000px;margin:18px auto;padding:0 16px;display:grid;gap:16px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:16px 18px;box-shadow:0 1px 2px #0001}
.card h2{font-size:14px;margin:0 0 10px;color:#334155}
.stats{display:flex;gap:12px;flex-wrap:wrap}.stat{flex:1;min-width:130px;background:#f8fafc;border-radius:12px;padding:10px 14px}
.stat b{display:block;font-size:24px}.stat span{font-size:12px;color:#64748b}
.stat.q{background:#eef2ff}.stat.q b,.stat.q span{color:#3730a3}
.ip{font-size:15px;font-weight:800;color:#4338ca}.small{font-size:12px;color:#64748b}
.sep{border-top:1px solid #e2e8f0;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:9px 8px;text-align:left;border-bottom:1px solid #e2e8f0}
th{font-size:12px;color:#64748b;font-weight:700}td.num{font-variant-numeric:tabular-nums}
.code{font-weight:800;color:#4338ca}.nick{font-weight:700}
button.kill{background:#dc2626;color:#fff;border:0;border-radius:10px;padding:6px 12px;font-weight:700;cursor:pointer}
button.kill:hover{background:#b91c1c}button.kill:disabled{background:#cbd5e1;color:#64748b;cursor:not-allowed}
.empty{color:#94a3b8;padding:14px 4px}.ev{font-family:Consolas,monospace;font-size:13px;line-height:1.7;color:#334155}
.warn{color:#b45309;font-size:12px}
.cols{display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap}.cols>.c1{flex:3 1 420px;min-width:0}.cols>.c2{flex:2 1 320px;min-width:0}
/* v5.1: 방 현황(15줄 높이)·최근 기록은 각 카드 안에서만 스크롤 */
#rooms,#ev{max-height:790px;overflow-y:auto}
#rooms th{position:sticky;top:0;background:#fff;z-index:1;box-shadow:0 1px 0 #e2e8f0}
.trow{display:flex;align-items:center;gap:8px;margin-bottom:12px}.trow h2{margin:0}
#light{margin-left:auto;display:inline-block;width:12px;height:12px;border-radius:50%;background:#94a3b8}
#light.on{background:#22c55e;box-shadow:0 0 0 3px #22c55e40}
#btnAccept{min-height:32px;border-radius:8px;padding:4px 12px;font-weight:700;font-size:13px;cursor:pointer;border:0;color:#fff;background:#15803d}
#btnAccept.on{background:#475569}
#notice{width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:10px 12px;font-size:14px;resize:vertical}
.nrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}
.mode{font-size:14px;color:#64748b}.mode.sel{color:#0f172a;font-weight:800}
#sw{position:relative;width:52px;height:28px;border-radius:99px;border:0;background:#4338ca;cursor:pointer;padding:0}
#sw i{position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:left .15s}
#sw.toast i{left:27px}
#btnNotice{margin-left:auto;min-height:40px;background:#4338ca;color:#fff;border:0;border-radius:10px;padding:8px 16px;font-weight:700;font-size:14px;cursor:pointer}
#schAt{border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font-size:14px;min-height:40px;background:#fff;color:#0f172a}
.sbtn{min-height:40px;background:#fff;color:#4338ca;border:1px solid #4338ca;border-radius:10px;padding:8px 14px;font-weight:700;font-size:14px;cursor:pointer}
#btnSchedList{margin-left:auto}
#schBox{position:fixed;inset:0;background:#0f172a73;display:none;align-items:center;justify-content:center;z-index:40}
#schBox.open{display:flex}
#schWin{width:min(680px,calc(100vw - 32px));max-height:calc(100vh - 64px);background:#fff;border-radius:16px;box-shadow:0 12px 40px #0f172a47;display:flex;flex-direction:column;overflow:hidden}
#schWin .phead b{flex:1}
#schList{overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.si{border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;background:#f8fafc}
.si .sh{font-size:13px;color:#475569;margin-bottom:4px}.si .sh b{color:#0f172a}
.si .late{color:#b45309;font-weight:700}
.si .st{font-size:14px;color:#0f172a;white-space:pre-wrap;word-break:break-word;line-height:1.5}
.si .sb{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
.si .sb button{min-height:36px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;padding:4px 12px;font-size:13px;font-weight:700;cursor:pointer;color:#334155}
.si .sb button[data-act=now]{background:#4338ca;color:#fff;border-color:#4338ca}
.si .sb button[data-act=del]{color:#b91c1c;border-color:#fca5a5}
.si textarea{width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font-size:14px}
.si .er{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}
.si input,.si select{border:1px solid #cbd5e1;border-radius:8px;padding:6px 8px;font-size:14px;min-height:36px}
#sent{margin-top:10px;border-top:1px solid #e2e8f0;padding-top:8px;font-size:13px;line-height:1.7;color:#334155}
#sent:empty{display:none}
#fab{position:fixed;right:24px;bottom:24px;width:60px;height:60px;border-radius:50%;background:#4338ca;color:#fff;border:0;box-shadow:0 6px 20px #4338ca73;cursor:pointer;display:flex;align-items:center;justify-content:center;z-index:30}
#fabN{position:absolute;top:-4px;right:-4px;background:#dc2626;color:#fff;font-size:12px;font-weight:800;border-radius:99px;min-width:22px;height:22px;padding:0 5px;display:none;align-items:center;justify-content:center;border:2px solid #f1f5f9}
#panel{position:fixed;right:24px;bottom:96px;width:min(720px,calc(100vw - 48px));height:min(540px,calc(100vh - 130px));background:#fff;border:1px solid #cbd5e1;border-radius:16px;box-shadow:0 12px 40px #0f172a47;display:none;flex-direction:column;overflow:hidden;z-index:20}
#panel.open{display:flex}
.phead{background:#1e293b;color:#fff;padding:10px 14px;display:flex;align-items:center;gap:10px}.phead b{font-size:15px;flex:1}
.phead button{min-height:36px;background:transparent;color:#e2e8f0;border:1px solid #64748b;border-radius:10px;padding:4px 12px;font-size:13px;cursor:pointer}
.pbody{flex:1;min-height:0;display:flex}
#plist{flex:0 0 34%;max-width:250px;overflow-y:auto;border-right:1px solid #e2e8f0;background:#fff}
.conv{display:block;width:100%;border:0;border-bottom:1px solid #e2e8f0;border-left:3px solid transparent;padding:12px 14px;cursor:pointer;background:#fff;text-align:left}
.conv.sel{border-left-color:#4338ca;background:#eef2ff}
.conv .l1,.conv .l2{display:flex;align-items:center;gap:8px}.conv .l2{margin-top:3px}
.conv .nm{font-size:14px;font-weight:700;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.conv .tm{font-size:12px;color:#64748b}
.conv .pv{font-size:13px;color:#475569;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.conv .un{background:#4338ca;color:#fff;font-size:12px;font-weight:700;border-radius:99px;min-width:20px;padding:1px 6px;text-align:center}
.conv .rm{font-size:12px;color:#64748b;margin-top:3px}
.pright{flex:1;min-width:0;display:flex;flex-direction:column;background:#fff}
#pinfo{padding:10px 14px;border-bottom:1px solid #e2e8f0}
#pinfo .n{font-size:15px;font-weight:800}#pinfo .s{font-size:12px;color:#64748b;margin-top:2px}
#msgs{flex:1;min-height:0;overflow-y:auto;background:#f8fafc;padding:12px 14px;display:flex;flex-direction:column;gap:12px}
.mq{align-self:flex-start;max-width:80%}.ma{align-self:flex-end;max-width:80%}
.bq{background:#fff;border:1px solid #e2e8f0;border-radius:14px 14px 14px 4px;padding:10px 12px;font-size:14px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
.ba{background:#4338ca;color:#fff;border-radius:14px 14px 4px 14px;padding:10px 12px;font-size:14px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
.meta{font-size:12px;color:#64748b;margin-top:3px}.ma .meta{text-align:right}
.exp{background:#fef3c7;color:#92400e;font-weight:700;border-radius:6px;padding:1px 6px;margin-left:6px}
.pinput{padding:10px 12px;border-top:1px solid #e2e8f0;display:flex;gap:8px;align-items:flex-end}
#draft{flex:1;border:1px solid #cbd5e1;border-radius:10px;padding:10px 12px;font-size:14px;resize:none}
#btnSend{min-height:44px;background:#4338ca;color:#fff;border:0;border-radius:10px;padding:8px 18px;font-weight:700;font-size:14px;cursor:pointer}
.pempty{margin:auto;color:#94a3b8}
</style></head><body>
<header><h1>계남중 파일업다운 · 노트북 서버</h1><span id="live" class="live off">연결 끊김</span><span id="up" class="small" style="color:#cbd5e1"></span></header>
<main>
<div class="card">
<h2>앱 [교사 설정]에 입력할 IP 주소 (학교 와이파이/학내망 주소) · 포트 <span id="port"></span></h2><div id="ips"></div>
<div class="sep"></div>
<div class="stats">
<div class="stat"><b id="s-clients">0</b><span>현재 접속 (대)</span></div>
<div class="stat"><b id="s-rooms">0</b><span>열려 있는 방 (개)</span></div>
<div class="stat"><b id="s-people">0</b><span>방에 있는 사람 (명)</span></div>
<div class="stat"><b id="s-peak">0</b><span>최고 접속 (대)</span></div>
<div class="stat"><b id="s-recent">0</b><span>최근 1분 새 접속</span></div>
<div class="stat q"><b id="s-pending">0</b><span>답변 대기 질문 (건)</span></div></div>
</div>
<div class="card">
<div class="trow"><h2>학생 소통</h2><span id="light" role="img" aria-label="질문 안 받는 중"></span><button id="btnAccept" type="button">질문 받기</button></div>
<div class="sep"></div>
<textarea id="notice" rows="2" maxlength="300" placeholder="학생 앱에 보낼 공지를 입력하세요" aria-label="공지 내용"></textarea>
<div class="nrow"><span id="mPopup" class="mode sel">팝업</span><button id="sw" type="button" role="switch" aria-checked="false" aria-label="공지 보이는 방식: 팝업 또는 토스트"><i></i></button><span id="mToast" class="mode">토스트</span><button id="btnNotice" type="button">전체 공지 보내기</button></div>
<div class="nrow"><input type="datetime-local" id="schAt" aria-label="공지를 보낼 날짜와 시간"><button id="btnSched" type="button" class="sbtn">이 시간에 보내도록 예약</button><button id="btnSchedList" type="button" class="sbtn">예약 목록 (<span id="schN">0</span>)</button></div>
<div id="sent"></div>
</div>
<div class="cols">
<div class="c1"><div class="card"><h2>방 현황</h2><div id="rooms"></div><div class="small" style="margin-top:8px">[방 끄기]를 누르면 그 방의 모든 기기가 방에서 나가 첫 화면으로 돌아갑니다. 다시 코드를 입력하면 새로 들어올 수 있습니다.</div></div></div>
<div class="c2"><div class="card"><h2>최근 기록</h2><div id="ev" class="ev"></div></div></div>
</div>
</main>
<div id="schBox"><div id="schWin" role="dialog" aria-label="예약된 공지 목록"><div class="phead"><b>예약된 공지 <span id="schCnt"></span></b><button id="schClose" type="button" aria-label="예약 목록 닫기">닫기</button></div><div id="schList"></div></div></div>
<div id="panel" role="dialog" aria-label="질문함">
<div class="phead"><b>질문함</b><button id="btnClose" type="button" aria-label="질문함 닫기">닫기</button></div>
<div class="pbody"><div id="plist"></div>
<div class="pright"><div id="pinfo"></div><div id="msgs"></div>
<div class="pinput"><textarea id="draft" rows="2" maxlength="500" placeholder="답변을 입력하세요" aria-label="답변 입력"></textarea><button id="btnSend" type="button">보내기</button></div></div></div>
</div>
<button id="fab" type="button" aria-label="질문함 열기"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"></path></svg><span id="fabN"></span></button>
<script>
const $=id=>document.getElementById(id);
function dur(ms){const s=Math.max(0,Math.floor(ms/1000));if(s<60)return s+'초';const m=Math.floor(s/60);if(m<60)return m+'분';return Math.floor(m/60)+'시간 '+(m%60)+'분'}
function esc(t){return String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function hm(t){const d=new Date(t);return ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2)}
function post(url,obj){return fetch(url,{method:'POST',headers:{'X-Gnup':'1','Content-Type':'application/json'},body:JSON.stringify(obj)}).then(r=>r.json())}
let D=null,sel='',panelOpen=false,lastKey='',toastMode=false,stick=true;
function draw(d){
  D=d;
  $('port').textContent=d.port;
  $('ips').innerHTML=d.addresses.length?d.addresses.map(a=>'<div class="ip">'+esc(a.ip)+' <span class="small">('+esc(a.name)+')</span></div>').join(''):'<div class="empty">IP 주소를 찾지 못했습니다. 와이파이 연결을 확인하세요.</div>';
  $('up').textContent='켜진 지 '+dur(d.now-d.startedAt)+' · 끊김 판정 '+d.aliveSec+'초';
  $('s-clients').textContent=d.clients;$('s-rooms').textContent=d.rooms.length;
  $('s-people').textContent=d.rooms.reduce((a,r)=>a+(r.count||0),0);$('s-peak').textContent=d.peak;$('s-recent').textContent=d.recent1m;
  $('s-pending').textContent=d.pendingQ||0;
  if(!d.rooms.length){$('rooms').innerHTML='<div class="empty">열려 있는 방이 없습니다.</div>'}
  else{$('rooms').innerHTML='<table><tr><th>방 코드</th><th>방장</th><th>인원</th><th>열린 지</th><th></th></tr>'+d.rooms.map(r=>
   '<tr><td class="code">#'+esc(r.room)+'</td><td class="nick">'+(r.known?esc(r.nick||'(이름 없음)'):'<span class="warn">정보 없음 (앱 v4.3 미만)</span>')+'</td><td class="num">'+(r.known?r.count+'명':'-')+'</td><td>'+dur(r.upMs)+'</td><td style="text-align:right">'+
   '<button class="kill" '+(r.known&&!r.closePending?'':'disabled')+' onclick="kill(\\''+esc(r.room)+'\\')">'+(r.closePending?'종료 중...':'방 끄기')+'</button></td></tr>').join('')+'</table>'}
  $('ev').innerHTML=d.events.length?d.events.slice().reverse().map(e=>'<div>'+esc(e)+'</div>').join(''):'<div class="empty">(아직 없음)</div>';
  drawComm(d);
  drawSched(d);
}
function drawComm(d){
  $('light').className=d.accept?'on':'';$('light').setAttribute('aria-label',d.accept?'질문 받는 중':'질문 안 받는 중');
  $('btnAccept').className=d.accept?'on':'';$('btnAccept').textContent=d.accept?'질문 안받기':'질문 받기';
  $('sent').innerHTML=(d.notices||[]).slice(0,5).map(n=>'<div><span style="font-family:Consolas,monospace;color:#64748b">['+hm(n.at)+']</span> <b>'+(n.mode==='toast'?'토스트':'팝업')+'</b> '+esc(n.text)+'</div>').join('');
  const th=d.threads||[];
  const un=th.reduce((a,t)=>a+t.unread,0);
  $('fabN').style.display=un>0?'flex':'none';$('fabN').textContent=un>99?'99+':un;
  if(!panelOpen)return;
  if(!sel||!th.some(t=>t.dev===sel))sel=th.length?th[0].dev:'';
  const cur=th.find(t=>t.dev===sel);
  if(cur&&cur.unread>0)post('/api/read',{dev:sel}).catch(()=>{});
  const key=JSON.stringify(th)+'|'+sel+'|'+Math.floor(d.now/60000);
  if(key===lastKey)return;lastKey=key;
  $('plist').innerHTML=th.length?th.map(t=>{const last=t.msgs[t.msgs.length-1];
    return '<button type="button" class="conv'+(t.dev===sel?' sel':'')+'" data-dev="'+esc(t.dev)+'"><div class="l1"><span class="nm">'+esc(t.nick||'(이름 없음)')+'</span><span class="tm">'+hm(last.at)+'</span></div><div class="l2"><span class="pv">'+(last.k==='a'?'선생님: ':'')+esc(last.text)+'</span>'+(t.unread>0?'<span class="un">'+t.unread+'</span>':'')+'</div><div class="rm">'+(t.room?'방 #'+esc(t.room):'방 밖')+'</div></button>'}).join(''):'<div class="empty">아직 질문이 없습니다.</div>';
  if(!cur){$('pinfo').innerHTML='';$('msgs').innerHTML='<div class="pempty">받은 질문이 여기에 나타납니다.</div>';return}
  $('pinfo').innerHTML='<div class="n">'+esc(cur.nick||'(이름 없음)')+'</div><div class="s">'+(cur.room?'방 #'+esc(cur.room):'방 밖')+' · 기기 …'+esc(cur.dev.slice(-4))+' · IP '+esc(cur.ip)+'</div>';
  const box=$('msgs');
  box.innerHTML=cur.msgs.map(m=>m.k==='q'
    ?'<div class="mq"><div class="bq">'+esc(m.text)+'</div><div class="meta">'+esc(m.nick||cur.nick||'')+' · '+hm(m.at)+(d.now-m.at>900000?'<span class="exp">15분 지남</span>':'')+'</div></div>'
    :'<div class="ma"><div class="ba">'+esc(m.text)+'</div><div class="meta">선생님 · '+hm(m.at)+' · '+(m.delivered?'학생 앱이 받음':'전달 대기 중')+'</div></div>').join('');
  if(stick)box.scrollTop=box.scrollHeight;
}
$('msgs').addEventListener('scroll',function(){const b=$('msgs');stick=b.scrollHeight-b.scrollTop-b.clientHeight<40});
$('plist').addEventListener('click',e=>{const b=e.target.closest('.conv');if(!b)return;sel=b.getAttribute('data-dev');stick=true;lastKey='';drawComm(D)});
$('fab').addEventListener('click',()=>{panelOpen=!panelOpen;$('panel').className=panelOpen?'open':'';stick=true;lastKey='';if(D)drawComm(D)});
$('btnClose').addEventListener('click',()=>{panelOpen=false;$('panel').className=''});
$('btnAccept').addEventListener('click',()=>{post('/api/accept',{on:!(D&&D.accept)}).catch(()=>alert('서버에 연결하지 못했습니다'))});
$('sw').addEventListener('click',()=>{toastMode=!toastMode;$('sw').className=toastMode?'toast':'';$('sw').setAttribute('aria-checked',String(toastMode));$('mPopup').className='mode'+(toastMode?'':' sel');$('mToast').className='mode'+(toastMode?' sel':'')});
$('btnNotice').addEventListener('click',async()=>{const t=$('notice').value.trim();if(!t)return;try{const j=await post('/api/notice',{text:t,mode:toastMode?'toast':'popup'});if(j.ok)$('notice').value='';else alert('실패: '+(j.error||''))}catch(e){alert('서버에 연결하지 못했습니다')}});
$('btnSend').addEventListener('click',async()=>{const t=$('draft').value.trim();if(!t||!sel)return;try{const j=await post('/api/answer',{dev:sel,text:t});if(j.ok){$('draft').value='';stick=true}else alert('실패: '+(j.error||''))}catch(e){alert('서버에 연결하지 못했습니다')}});
function pad2(n){return ('0'+n).slice(-2)}
function fmtAt(t){const d=new Date(t);return (d.getMonth()+1)+'월 '+d.getDate()+'일 '+pad2(d.getHours())+':'+pad2(d.getMinutes())}
function localVal(t){const d=new Date(t);return d.getFullYear()+'-'+pad2(d.getMonth()+1)+'-'+pad2(d.getDate())+'T'+pad2(d.getHours())+':'+pad2(d.getMinutes())}
let schOpen=false,schEdit='',schKey='';
function drawSched(d){
  const L=d.sched||[];
  $('schN').textContent=L.length;
  if(!schOpen)return;
  if(schEdit&&L.some(x=>x.id===schEdit))return;
  if(schEdit)schEdit='';
  const key=JSON.stringify(L)+'|'+Math.floor(d.now/60000);
  if(key===schKey)return;schKey=key;
  $('schCnt').textContent='('+L.length+'건)';
  $('schList').innerHTML=L.length?L.map(x=>'<div class="si"><div class="sh"><b>'+esc(fmtAt(x.at))+'</b> · '+(x.mode==='toast'?'토스트':'팝업')+(x.at<=d.now?' · <span class="late">시간이 지났지만 보내지 못함</span>':'')+'</div><div class="st">'+esc(x.text)+'</div><div class="sb"><button type="button" data-act="edit" data-id="'+esc(x.id)+'">수정</button><button type="button" data-act="now" data-id="'+esc(x.id)+'">지금전송</button><button type="button" data-act="del" data-id="'+esc(x.id)+'">삭제</button></div></div>').join(''):'<div class="empty">예약된 공지가 없습니다.</div>';
}
function editForm(x){
  const at=x.at>Date.now()?x.at:Date.now()+600000;
  return '<div class="si" data-id="'+esc(x.id)+'"><textarea id="schEt" rows="3" maxlength="300" aria-label="공지 내용">'+esc(x.text)+'</textarea><div class="er"><input type="datetime-local" id="schEa" value="'+localVal(at)+'" aria-label="보낼 날짜와 시간"><select id="schEm" aria-label="보이는 방식"><option value="popup"'+(x.mode==='toast'?'':' selected')+'>팝업</option><option value="toast"'+(x.mode==='toast'?' selected':'')+'>토스트</option></select></div><div class="sb"><button type="button" data-act="save" data-id="'+esc(x.id)+'" style="background:#4338ca;color:#fff;border-color:#4338ca">저장</button><button type="button" data-act="cancel">취소</button></div></div>';
}
async function schCall(path,obj){try{const j=await post('/api/sched'+path,obj);if(!j.ok){alert('실패: '+(j.error||''));return false}return true}catch(e){alert('서버에 연결하지 못했습니다');return false}}
$('schAt').value=localVal(Date.now()+600000);
$('btnSched').addEventListener('click',async()=>{
  const t=$('notice').value.trim(),v=$('schAt').value;
  if(!t){alert('공지 내용을 먼저 입력하세요');return}
  if(!v){alert('보낼 날짜와 시간을 정하세요');return}
  const at=new Date(v).getTime();
  if(!(at>Date.now())){alert('보낼 시간은 지금보다 뒤여야 합니다');return}
  if(await schCall('',{text:t,mode:toastMode?'toast':'popup',at})){$('notice').value='';$('schAt').value=localVal(at)}
});
$('btnSchedList').addEventListener('click',()=>{schOpen=true;schEdit='';schKey='';$('schBox').className='open';if(D)drawSched(D)});
$('schClose').addEventListener('click',()=>{schOpen=false;schEdit='';$('schBox').className=''});
$('schBox').addEventListener('click',e=>{if(e.target===$('schBox')){schOpen=false;schEdit='';$('schBox').className=''}});
$('schList').addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  const act=b.getAttribute('data-act'),id=b.getAttribute('data-id');
  const x=((D&&D.sched)||[]).find(y=>y.id===id);
  if(act==='edit'&&x){schEdit=id;b.closest('.si').outerHTML=editForm(x)}
  else if(act==='cancel'){schEdit='';schKey='';drawSched(D)}
  else if(act==='save'){
    const at=new Date($('schEa').value).getTime();
    if(!(at>Date.now())){alert('보낼 시간은 지금보다 뒤여야 합니다');return}
    if(await schCall('/edit',{id,text:$('schEt').value,mode:$('schEm').value,at})){schEdit='';schKey='';if(D)drawSched(D)}
  }
  else if(act==='del'){if(confirm('이 예약을 삭제할까요?')){await schCall('/del',{id});schKey=''}}
  else if(act==='now'){if(confirm('지금 바로 학생들에게 보낼까요?')){await schCall('/now',{id});schKey=''}}
});
async function kill(room){
  if(!confirm('방 #'+room+' 을(를) 끌까요?\\n이 방의 모든 기기가 방에서 나가게 됩니다.'))return;
  try{const r=await fetch('/api/close',{method:'POST',headers:{'X-Gnup':'1','Content-Type':'application/json'},body:JSON.stringify({room})});const j=await r.json();if(!j.ok)alert('실패: '+(j.error||''))}catch(e){alert('서버에 연결하지 못했습니다')}
}
let es;function connect(){es=new EventSource('/api/stream');es.onmessage=e=>{$('live').textContent='실시간 연결됨';$('live').className='live';draw(JSON.parse(e.data))};es.onerror=()=>{$('live').textContent='연결 끊김';$('live').className='live off'}}
connect();
</script></body></html>`;

function threadList() {
  return [...threads.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, 200).map(t => ({
    dev: t.dev, nick: t.nick, room: t.room, ip: t.ip, unread: t.unread,
    msgs: t.msgs.slice(-30).map(m => ({ id: m.id, k: m.k, text: m.text, at: m.at, nick: m.nick || '', delivered: !!m.delivered }))
  }));
}
function pendingCount() {
  let n = 0;
  for (const t of threads.values()) if (t.msgs.length && t.msgs[t.msgs.length - 1].k === 'q') n++;
  return n;
}
// 요청 본문 읽기 (한도를 넘으면 413으로 끊음)
function readBody(req, res, limit, cb, extra) {
  let body = '', over = false;
  req.on('data', (c) => {
    if (over) return;
    body += c;
    if (body.length > limit) { over = true; res.setHeader('Connection', 'close'); json(res, 413, { ok: false, reason: 'big' }, extra); }
  });
  req.on('end', () => {
    if (over) return;
    let o = null; try { o = JSON.parse(body); } catch (e) {}
    cb(o);
  });
  req.on('error', () => {});
}
function adminOk(req, res) {
  const origin = req.headers.origin;
  if (req.headers['x-gnup'] !== '1' || (origin && origin !== `http://localhost:${DASH_PORT}` && origin !== `http://127.0.0.1:${DASH_PORT}`)) { json(res, 403, { ok: false, error: '허용되지 않은 요청' }); return false; }
  return true;
}
function cleanText(t, max) { return String(t == null ? '' : t).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max); }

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
    return readBody(req, res, 2000, (o) => {
      const room = o && String(o.room || '');
      if (!o || !/^\d{5}$/.test(room)) return json(res, 400, { ok: false }, CORS);
      if (closedRecently.has(room)) return json(res, 200, Object.assign({ ok: true, close: false }, commState(o)), CORS);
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
      json(res, 200, Object.assign({ ok: true, close }, commState(o)), CORS);
      pushState();
    }, CORS);
  }
  // 1-2) v5.0: 학생 앱이 질문을 보내는 곳
  if (url === '/gnup/ask') {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (req.method !== 'POST') return json(res, 405, { ok: false }, CORS);
    return readBody(req, res, 1500, (o) => {
      if (!o) return json(res, 400, { ok: false, reason: 'bad' }, CORS);
      const dev = String(o.dev || '');
      if (!DEV_RE.test(dev)) return json(res, 400, { ok: false, reason: 'bad' }, CORS);
      if (!acceptQ) return json(res, 200, { ok: false, reason: 'off' }, CORS);
      const text = cleanText(o.text, 400);
      if (!text) return json(res, 400, { ok: false, reason: 'empty' }, CORS);
      if ([...text].length > Q_MAX_CHARS) return json(res, 400, { ok: false, reason: 'long', max: Q_MAX_CHARS }, CORS);
      const now = Date.now();
      const gap = now - (lastAsk.get(dev) || 0);
      if (gap < Q_GAP_MS) return json(res, 200, { ok: false, reason: 'rate', waitSec: Math.max(1, Math.ceil((Q_GAP_MS - gap) / 1000)) }, CORS);
      let t = threads.get(dev);
      if (!t) {
        cleanThreads();
        if (threads.size >= 300) return json(res, 200, { ok: false, reason: 'full' }, CORS);
        t = { dev, nick: '', room: '', ip: '', lastAt: now, unread: 0, msgs: [] };
        threads.set(dev, t);
      }
      const nick = cleanText(o.nick, 30), room = /^\d{5}$/.test(String(o.room || '')) ? String(o.room) : '';
      t.nick = nick; t.room = room; t.ip = clientIp(req); t.lastAt = now; t.unread++;
      if (t.msgs.length >= 60) t.msgs.splice(0, t.msgs.length - 59);
      t.msgs.push({ id: 'q' + (++msgSeq), k: 'q', text, at: now, nick });
      lastAsk.set(dev, now);
      addEvent(`질문 접수 (${nick || '이름 없음'} · ${room ? '방 #' + room : '방 밖'})`);
      json(res, 200, { ok: true }, CORS);
      pushState();
    }, CORS);
  }
  // 1-3) v5.0: 학생 앱이 질문 받기 상태·새 공지·내 질문의 답변을 확인하는 곳
  if (url === '/gnup/poll') {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    if (req.method !== 'POST') return json(res, 405, { ok: false }, CORS);
    return readBody(req, res, 2000, (o) => {
      if (!o) return json(res, 400, { ok: false }, CORS);
      const out = Object.assign({ ok: true }, commState(o), { answers: [] });
      const dev = String(o.dev || '');
      const t = DEV_RE.test(dev) ? threads.get(dev) : null;
      if (t) {
        const ack = Array.isArray(o.ack) ? o.ack.slice(0, 20).map(String) : [];
        let acked = false;
        if (ack.length) t.msgs.forEach(m => { if (m.k === 'a' && !m.delivered && ack.indexOf(m.id) >= 0) { m.delivered = true; acked = true; } });
        t.msgs.forEach((m, i) => { if (m.k === 'a' && !m.delivered && out.answers.length < 10) out.answers.push({ id: m.id, text: m.text, at: m.at, q: lastQuestionText(t, i).slice(0, 200) }); });
        if (acked) pushState();
      }
      json(res, 200, out, CORS);
    }, CORS);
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
    if (!adminOk(req, res)) return;
    return readBody(req, res, 1000, (o) => {
      const room = o && String(o.room || '');
      const v = room && rooms.get(room);
      if (!v) return json(res, 404, { ok: false, error: '그 방이 목록에 없습니다 (앱 v4.3 미만이거나 이미 닫힘)' });
      v.closePending = true;
      addEvent(`방 #${room} 끄기 요청 (방장 앱이 5초 안에 받아 갑니다)`);
      json(res, 200, { ok: true });
      pushState();
    });
  }
  // v5.0: 질문 받기 켜기/끄기
  if (req.method === 'POST' && url === '/api/accept') {
    if (!adminOk(req, res)) return;
    return readBody(req, res, 300, (o) => {
      if (!o || typeof o.on !== 'boolean') return json(res, 400, { ok: false, error: '잘못된 요청' });
      if (acceptQ !== o.on) { acceptQ = o.on; addEvent(o.on ? '질문 받기 켬' : '질문 받기 끔'); }
      json(res, 200, { ok: true, accept: acceptQ });
      pushState();
    });
  }
  // v5.0: 전체 공지 보내기
  if (req.method === 'POST' && url === '/api/notice') {
    if (!adminOk(req, res)) return;
    return readBody(req, res, 2500, (o) => {
      const text = cleanText(o && o.text, NOTICE_MAX);
      if (!text) return json(res, 400, { ok: false, error: '공지 내용이 비어 있습니다' });
      const mode = o.mode === 'toast' ? 'toast' : 'popup';
      const n = publishNotice(text, mode);
      addEvent(`전체 공지 전송 (${mode === 'toast' ? '토스트' : '팝업'})`);
      json(res, 200, { ok: true, id: n.id });
      pushState();
    });
  }
  // v5.6: 공지 예약 — 등록 · 수정 · 삭제 · 지금 전송
  if (req.method === 'POST' && url.indexOf('/api/sched') === 0) {
    if (!adminOk(req, res)) return;
    return readBody(req, res, 2500, (o) => {
      if (!o) return json(res, 400, { ok: false, error: '잘못된 요청' });
      const act = url.slice('/api/sched'.length);          // '' 등록 · /edit · /del · /now
      const mk = () => {
        const text = cleanText(o.text, NOTICE_MAX), at = Number(o.at);
        if (!text) return { error: '공지 내용이 비어 있습니다' };
        if (!isFinite(at) || at <= Date.now()) return { error: '보낼 시간은 지금보다 뒤여야 합니다' };
        return { text, at: Math.floor(at), mode: o.mode === 'toast' ? 'toast' : 'popup' };
      };
      const item = act === '' ? null : sched.find(x => x.id === String(o.id || ''));
      if (act === '') {
        const v = mk(); if (v.error) return json(res, 400, { ok: false, error: v.error });
        const x = { id: 's' + (++schedSeq), text: v.text, mode: v.mode, at: v.at };
        sched.push(x); sortSched(); saveSched();
        addEvent('공지 예약 등록 (' + new Date(x.at).toLocaleString('ko-KR') + ')');
        json(res, 200, { ok: true, id: x.id }); return pushState();
      }
      if (act !== '/edit' && act !== '/del' && act !== '/now') return json(res, 404, { ok: false });
      if (!item) return json(res, 404, { ok: false, error: '그 예약이 없습니다 (이미 전송되었거나 삭제됨)' });
      if (act === '/edit') {
        const v = mk(); if (v.error) return json(res, 400, { ok: false, error: v.error });
        item.text = v.text; item.mode = v.mode; item.at = v.at; sortSched(); saveSched();
        addEvent('예약 공지 수정 (' + new Date(item.at).toLocaleString('ko-KR') + ')');
      } else if (act === '/del') {
        sched.splice(sched.indexOf(item), 1); saveSched();
        addEvent('예약 공지 삭제');
      } else {
        sched.splice(sched.indexOf(item), 1); saveSched();
        publishNotice(item.text, item.mode);
        addEvent('예약 공지를 지금 전송 (' + (item.mode === 'toast' ? '토스트' : '팝업') + ')');
      }
      json(res, 200, { ok: true }); pushState();
    });
  }
  // v5.0: 질문에 답변 보내기
  if (req.method === 'POST' && url === '/api/answer') {
    if (!adminOk(req, res)) return;
    return readBody(req, res, 2500, (o) => {
      const dev = String(o && o.dev || '');
      const t = DEV_RE.test(dev) && threads.get(dev);
      const text = cleanText(o && o.text, ANSWER_MAX);
      if (!t) return json(res, 404, { ok: false, error: '질문이 보관 시간(2시간)을 넘어 사라졌습니다' });
      if (!text) return json(res, 400, { ok: false, error: '답변이 비어 있습니다' });
      const now = Date.now();
      if (t.msgs.length >= 60) t.msgs.splice(0, t.msgs.length - 59);
      t.msgs.push({ id: 'a' + String(startedAt) + '-' + (++msgSeq), k: 'a', text, at: now, delivered: false });
      t.lastAt = now; t.unread = 0;
      addEvent(`답변 전송 (${t.nick || '이름 없음'} · ${t.room ? '방 #' + t.room : '방 밖'})`);
      json(res, 200, { ok: true });
      pushState();
    });
  }
  // v5.0: 질문함에서 대화를 열어 읽음 처리
  if (req.method === 'POST' && url === '/api/read') {
    if (!adminOk(req, res)) return;
    return readBody(req, res, 300, (o) => {
      const t = threads.get(String(o && o.dev || ''));
      if (t && t.unread) { t.unread = 0; pushState(); }
      json(res, 200, { ok: true });
    });
  }
  json(res, 404, { ok: false });
});
dash.on('error', (e) => { addEvent('상태 화면 서버 오류: ' + (e && e.message ? e.message : e)); console.log('※ 상태 화면 포트 ' + DASH_PORT + ' 을(를) 열지 못했습니다: ' + (e && e.message ? e.message : e)); });

function openBrowser(url) {
  if (process.env.NO_BROWSER === '1') return;
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, { windowsHide: true }, () => {});
}

dash.listen(DASH_PORT, () => {
  const url = `http://localhost:${DASH_PORT}`;
  console.log('==================================================');
  console.log(' 계남중 파일업다운 · 노트북 서버가 켜졌습니다');
  console.log(` 연결 포트 ${PORT}  ·  상태 화면 ${url}  (잠시 뒤 브라우저가 자동으로 열립니다)`);
  addressList().forEach(a => console.log(`   앱에 입력할 IP: ${a.ip}  (${a.name})`));
  console.log(process.env.GNUP_TRAY === '1' ? ' ※ 시계 옆 트레이 아이콘을 우클릭 → [서버 끄기]로 끕니다.' : ' ※ 이 검은 창을 닫으면 서버가 꺼집니다. 최소화해서 두세요.');
  console.log('==================================================');
  openBrowser(url);
});

addEvent('서버가 켜졌습니다');
loadSched();
setInterval(schedFire, 1000);
schedFire();
setInterval(cleanThreads, 60000);
setInterval(() => { pushState(); }, 2000);   // 상태 화면 실시간 갱신(시간 흐름 반영)

process.on('uncaughtException', (e) => addEvent('예외(계속 실행): ' + (e && e.message ? e.message : e)));
process.on('unhandledRejection', (e) => addEvent('예외(계속 실행): ' + (e && e.message ? e.message : e)));
