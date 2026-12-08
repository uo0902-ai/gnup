/**
 * 파일업다운 실시간질문 모바일 연동 - 구글 스크립트 (v1.0)
 *
 * ★ 기존 '전송 기록 수신 스크립트(Code.gs)'와는 완전히 별개입니다. 새 Apps Script 프로젝트를 하나 만들어 쓰세요.
 *   (학생 기록·선생님께 전송 기능과 서로 영향을 주지 않습니다)
 *
 * 하는 일: 노트북의 '연동 프로그램'(mobile-link.js)이 질문 목록을 이곳에 올리고,
 *          폰 화면(mobile-link/index.html)이 그것을 보여 줍니다.
 *          폰에서 쓴 답변·질문 받기/안받기·읽음 표시는 이곳에 잠시 쌓였다가 노트북이 가져갑니다.
 *          보관은 구글 임시 저장소(CacheService, 최대 6시간)이고 시트·드라이브에는 아무것도 저장하지 않습니다.
 *
 * 설치(처음 한 번):
 *  1) https://script.google.com → 새 프로젝트 → 이 코드 전체를 붙여넣고 저장
 *  2) 왼쪽 톱니바퀴(프로젝트 설정) → 맨 아래 '스크립트 속성' → 속성 추가
 *       이름: QM_PASS      값: 연동 비밀번호 (8자 이상, 폰과 노트북에서 같은 값을 씁니다)
 *  3) 오른쪽 위 배포 → 새 배포 → 유형 '웹 앱' → 실행: 나 / 액세스 권한: 모든 사용자 → 배포 → 웹 앱 URL 복사
 *  (이 코드를 고친 뒤에는 배포 → 배포 관리 → 연필 → 버전: 새 버전 → 배포)
 */
var VER = 'v1.0';
var QM_TTL = 21600;          // 6시간
var QM_MAX_CMDS = 50;        // 노트북이 가져가기 전에 쌓아 둘 수 있는 폰 요청 수
var QM_TEXT_MAX = 500;

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function doGet() {
  return ContentService.createTextOutput('계남중 파일업다운 실시간질문 모바일 연동 준비됨 (스크립트 ' + VER + ')');
}

function readCmds_(C) {
  try { var a = JSON.parse(C.get('qm_cmds') || '[]'); return Array.isArray(a) ? a : []; } catch (x) { return []; }
}

function doPost(e) {
  var b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return json_({ ok: false, error: '잘못된 요청' }); }
  if (!b || (b.action !== 'qmPush' && b.action !== 'qmPhone')) return json_({ ok: false, error: '잘못된 요청' });
  var pass = PropertiesService.getScriptProperties().getProperty('QM_PASS') || '';
  if (pass.length < 8) return json_({ ok: false, code: 'nopass', error: '스크립트 속성에 QM_PASS(8자 이상)가 아직 설정되지 않았습니다' });
  if (String(b.pass || '') !== pass) {
    Utilities.sleep(2000);                         // 비밀번호를 계속 찍어 보는 것을 늦춤
    return json_({ ok: false, code: 'pass', error: '비밀번호가 맞지 않습니다' });
  }
  var C = CacheService.getScriptCache();
  var now = Date.now();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var cmds = readCmds_(C);
    if (b.action === 'qmPush') {                   // 노트북 연동 프로그램이 호출
      var ack = Array.isArray(b.ack) ? b.ack.map(String) : [];
      if (ack.length) {
        cmds = cmds.filter(function (c) { return ack.indexOf(c.id) < 0; });
        C.put('qm_cmds', JSON.stringify(cmds), QM_TTL);
      }
      if (b.state && typeof b.state === 'object') {
        var raw = JSON.stringify({ state: b.state, serverAt: now });
        if (raw.length > 95000) return json_({ ok: false, error: '질문 목록이 너무 큽니다' });
        C.put('qm_state', raw, QM_TTL);
      }
      return json_({ ok: true, now: now, cmds: cmds.slice(0, 20), phoneAt: Number(C.get('qm_phoneAt') || 0) });
    }
    // 폰 화면이 호출
    C.put('qm_phoneAt', String(now), 600);
    if (b.op === 'answer' || b.op === 'accept' || b.op === 'read') {
      var id = String(b.id || '');
      if (!/^[A-Za-z0-9_\-]{4,40}$/.test(id)) return json_({ ok: false, error: '요청 번호가 올바르지 않습니다' });
      var cmd = { id: id, type: b.op, at: now };
      if (b.op === 'accept') {
        if (typeof b.on !== 'boolean') return json_({ ok: false, error: '요청이 올바르지 않습니다' });
        cmd.on = b.on;
      } else {
        var dev = String(b.dev || '');
        if (!/^[A-Za-z0-9_\-]{4,64}$/.test(dev)) return json_({ ok: false, error: '대상이 올바르지 않습니다' });
        cmd.dev = dev;
        if (b.op === 'answer') {
          cmd.text = String(b.text == null ? '' : b.text).trim().slice(0, QM_TEXT_MAX);
          if (!cmd.text) return json_({ ok: false, error: '답변이 비어 있습니다' });
        }
      }
      var dup = cmds.some(function (c) { return c.id === id; });
      if (!dup) {
        if (cmds.length >= QM_MAX_CMDS) return json_({ ok: false, error: '노트북이 아직 가져가지 않은 요청이 너무 많습니다. 노트북 연동 프로그램을 확인하세요' });
        cmds.push(cmd);
        C.put('qm_cmds', JSON.stringify(cmds), QM_TTL);
      }
      return json_({ ok: true, now: now });
    }
    var st = null;
    try { st = JSON.parse(C.get('qm_state') || 'null'); } catch (x) { st = null; }
    return json_({ ok: true, now: now, state: st ? st.state : null, serverAt: st ? st.serverAt : 0, waiting: cmds.map(function (c) { return c.id; }) });
  } finally {
    lock.releaseLock();
  }
}
