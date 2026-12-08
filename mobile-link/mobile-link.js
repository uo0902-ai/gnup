'use strict';
/**
 * 파일업다운 실시간질문 모바일 연동 - 노트북 연동 프로그램 (v1.0)
 *
 * ★ 노트북 서버(server.js)와는 별개의 프로그램입니다. 서버 코드는 전혀 바꾸지 않고,
 *   서버가 이미 가진 '이 노트북 안에서만 열리는 관리 통로'(/api/state, /api/answer, /api/accept, /api/read)만 부릅니다.
 *   그래서 이 프로그램이 멈추거나 오류가 나도 학생 접속(서버)에는 영향이 없습니다.
 *
 * 하는 일 (노트북에서 밖으로 나가는 통신만 사용):
 *   3~15초마다 서버의 질문 목록을 읽어 구글 스크립트에 올리고,
 *   폰에서 쓴 답변·질문 받기/안받기·읽음 표시를 받아 서버에 전달합니다.
 * 필요: Node.js 18 이상 (서버와 같은 것), 설치할 부품 없음.
 */
const fs = require('fs');
const path = require('path');
const net = require('net');

const VER = 'v1.0';
const CFG_FILE = process.env.MOBILE_LINK_CONFIG || path.join(__dirname, 'mobile-link.json');
const LOG_FILE = path.join(__dirname, 'mobile-link-log.txt');
const LOCK_PORT = parseInt(process.env.MOBILE_LINK_LOCK_PORT || '19799', 10);   // 같은 프로그램을 두 번 켜지 않기 위한 자리
const PHONE_PAGE = 'https://uo0902-ai.github.io/gnup/mobile-link/';
const FAST_MS = 3000, IDLE_MS = 15000, PHONE_ACTIVE_MS = 90000, MIN_GAP_MS = 2000;
const GAS_RE = /^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/;

function log(msg) {
  const line = '[' + new Date().toLocaleString('ko-KR') + '] ' + msg;
  console.log(line);
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 300000) fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.txt$/, '.old.txt'));
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch (e) { /* 기록을 못 남겨도 계속 */ }
}
process.on('uncaughtException', (e) => log('예상하지 못한 오류(계속 실행): ' + (e && e.stack ? e.stack.split('\n')[0] : e)));
process.on('unhandledRejection', (e) => log('예상하지 못한 오류(계속 실행): ' + (e && e.message ? e.message : e)));

if (typeof fetch !== 'function') { log('Node.js 18 이상이 필요합니다. https://nodejs.org 에서 LTS 버전을 설치하세요.'); process.exit(1); }

let cfg;
try { cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); }
catch (e) { log('설정 파일을 읽지 못했습니다: ' + CFG_FILE + ' (mobile-link.example.json 을 복사해 mobile-link.json 으로 만들고 내용을 채우세요)'); process.exit(1); }
const GAS_URL = String(cfg.url || '').trim();
const PASS = String(cfg.pass || '');
const DASH = 'http://localhost:' + (parseInt(cfg.dashPort, 10) || 9001);     // 서버의 상태 화면 포트 (서버 포트 + 1)
if (!GAS_RE.test(GAS_URL) && process.env.MOBILE_LINK_ALLOW_ANY_URL !== '1') { log('mobile-link.json 의 url 이 구글 스크립트 웹 앱 주소(…/exec)가 아닙니다.'); process.exit(1); }
if (PASS.length < 8) { log('mobile-link.json 의 pass(연동 비밀번호)는 8자 이상이어야 합니다.'); process.exit(1); }

// ---- 서버(이 노트북) 쪽 관리 통로
async function local(p, body) {
  const r = await fetch(DASH + p, { method: body ? 'POST' : 'GET', headers: { 'X-Gnup': '1', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
  let j = null; try { j = await r.json(); } catch (e) { /* 아래에서 처리 */ }
  return { status: r.status, j };
}

// ---- 폰에 보여 줄 상태 만들기
const done = new Map();            // 처리한 폰 요청 번호 -> '' (성공) 또는 오류 문구
let ackList = [];                  // 구글 스크립트에 "가져갔다"고 알릴 번호
let lastGood = { accept: false, threads: [] };
function buildState(snap, serverUp) {
  if (snap) {
    lastGood = {
      accept: !!snap.accept,
      threads: (snap.threads || []).slice(0, 40).map(t => ({
        dev: t.dev, nick: t.nick, room: t.room, unread: t.unread,
        msgs: (t.msgs || []).slice(-10).map(m => ({ k: m.k, text: m.text, at: m.at, delivered: !!m.delivered }))
      }))
    };
  }
  const doneObj = {}; [...done].slice(-30).forEach(([id, v]) => { doneObj[id] = v; });
  let st = { serverUp, accept: lastGood.accept, threads: lastGood.threads, done: doneObj };
  while (st.threads.length && JSON.stringify(st).length > 80000) st = Object.assign({}, st, { threads: st.threads.slice(0, st.threads.length - 1) });   // 구글 임시 저장소 한도(100KB) 안으로
  return st;
}

// ---- 폰에서 온 요청을 서버에 전달
async function apply(c) {
  if (!c || typeof c.id !== 'string') return false;
  if (done.has(c.id)) { if (ackList.indexOf(c.id) < 0) ackList.push(c.id); return false; }
  let err = '', changed = false;
  try {
    let r = null;
    if (c.type === 'answer') r = await local('/api/answer', { dev: c.dev, text: c.text });
    else if (c.type === 'accept' && typeof c.on === 'boolean') r = await local('/api/accept', { on: c.on });
    else if (c.type === 'read') r = await local('/api/read', { dev: c.dev });
    else err = '알 수 없는 요청';
    if (r) { if (r.status === 200 && r.j && r.j.ok) changed = true; else err = (r.j && r.j.error) || '서버가 요청을 받아들이지 않았습니다'; }
  } catch (e) { err = '노트북의 접속 서버에 연결하지 못했습니다'; }
  done.set(c.id, err);
  while (done.size > 200) done.delete(done.keys().next().value);
  ackList.push(c.id);
  if (c.type === 'answer') log(err ? '폰 답변 전달 실패: ' + err : '폰 답변을 학생에게 전달함');
  else if (c.type === 'accept') log(err ? '폰의 질문 받기 변경 실패: ' + err : '폰에서 질문 받기를 ' + (c.on ? '켬' : '끔'));
  return changed;
}

// ---- 구글 스크립트와 주고받기
let busy = false, lastPush = 0, lastSig = '', fails = 0, phoneSeenAt = 0, connected = false, srvUp = null;
async function push(state, sig) {
  busy = true; lastPush = Date.now();
  const sendAck = ackList.slice();
  try {
    const r = await fetch(GAS_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow',
      body: JSON.stringify({ action: 'qmPush', pass: PASS, ack: sendAck, state }), signal: AbortSignal.timeout(20000) });
    const txt = await r.text();
    let j = null; try { j = JSON.parse(txt); } catch (e) { /* 아래 */ }
    if (!j) throw new Error('구글 스크립트가 올바르게 응답하지 않았습니다 (웹 앱 URL, 배포가 최신인지, 액세스 권한이 "모든 사용자"인지 확인)');
    if (!j.ok) throw new Error(j.error || '구글 스크립트 오류');
    ackList = ackList.filter(id => sendAck.indexOf(id) < 0);
    lastSig = sig;
    phoneSeenAt = Number(j.phoneAt) > 0 && Number(j.now) > 0 ? Date.now() - Math.max(0, Number(j.now) - Number(j.phoneAt)) : 0;   // 구글 시계 기준 경과를 이 노트북 시계로
    if (!connected || fails) log('구글 스크립트와 연결됨');
    connected = true; fails = 0;
    let changed = false;
    for (const c of (Array.isArray(j.cmds) ? j.cmds : [])) { if (await apply(c)) changed = true; }
    if (Array.isArray(j.cmds) && j.cmds.length) lastPush = 0;     // 처리 결과를 바로 다시 올림
    if (changed) lastPush = 0;
  } catch (e) {
    const msg = e && e.name === 'TimeoutError' ? '구글 스크립트 응답 시간 초과' : (e && e.message ? e.message : String(e));
    if (connected || fails === 0) log('구글 스크립트 연결 실패: ' + msg);
    connected = false; fails++;
  } finally { busy = false; }
}
async function tick() {
  if (busy) return;
  busy = true;
  try {
    let snap = null;
    try { const r = await local('/api/state'); if (r.status === 200 && r.j) snap = r.j; } catch (e) { /* 서버가 꺼져 있음 */ }
    if ((snap ? true : false) !== srvUp) { srvUp = !!snap; log(srvUp ? '노트북 접속 서버(server.js)를 찾음' : '노트북 접속 서버(server.js)에 연결할 수 없음 — 서버가 켜져 있는지 확인하세요'); }
    const state = buildState(snap, !!snap);
    const sig = JSON.stringify(state);
    const now = Date.now(), gap = now - lastPush, active = now - phoneSeenAt < PHONE_ACTIVE_MS;
    let every = active ? FAST_MS : IDLE_MS;
    if (fails) every = Math.min(60000, Math.max(every, 5000 * fails));        // 실패하면 점점 천천히 다시 시도
    if (gap >= every || (!fails && sig !== lastSig && gap >= MIN_GAP_MS)) await push(state, sig);
  } catch (e) { log('확인 중 오류: ' + (e && e.message ? e.message : e)); }
  finally { busy = false; }
}

// ---- 시작: 같은 프로그램이 이미 켜져 있으면 조용히 끝냄
const lock = net.createServer();
lock.on('error', (e) => { if (e && e.code === 'EADDRINUSE') { console.log('폰 연동 프로그램이 이미 실행 중입니다.'); process.exit(0); } log('시작 오류: ' + e.message); process.exit(1); });
lock.listen(LOCK_PORT, '127.0.0.1', () => {
  log('==== 폰 연동 프로그램 ' + VER + ' 시작 ====');
  log('서버 관리 통로: ' + DASH + ' · 구글 스크립트: 설정됨');
  log('폰에서 처음 열 주소(한 번만): ' + PHONE_PAGE + '#u=' + encodeURIComponent(GAS_URL));
  setInterval(tick, 1000);
  tick();
});
