/**
 * 체크아웃 시각·청소 시간 변경 재확인 팝업 (DEC-27) — 대시보드 ⚙설정과 청소 관리 › 숙소 설정이 같이 쓴다.
 * 무엇이 바뀌는지는 src/domain/cleaningSlotSettingsDomain.js 가 정하고, 이 화면은 보여 주기만 한다.
 * confirm() 대신 쓰는 팝업이라(코드 규칙) 취소·변경 두 버튼 모두 배경색·테두리·레이블을 갖는다.
 */
export default function SlotChangeConfirmDialog({ changes, currentSlot, onConfirm, onCancel }) {
  const checkoutChanged = changes.some(change => change.key === 'checkoutHour');
  return (
    <div
      // 바깥을 누르면 취소 — 이 팝업은 설정 창 안에 그려지므로 클릭이 설정 창 바깥(닫기)까지 올라가지 않게 막는다
      onClick={e => { e.stopPropagation(); onCancel(); }}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', zIndex: 9500,
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
        fontFamily: "'DM Sans', sans-serif",
      }}
    >
      <div
        role="alertdialog" aria-modal="true" aria-labelledby="slot-change-title"
        onClick={e => e.stopPropagation()}
        style={{
          background: '#fff', borderRadius: 14, padding: 22, width: 400, maxWidth: '100%',
          boxShadow: '0 20px 60px rgba(0,0,0,0.25)', border: '1.5px solid #fcd34d',
        }}
      >
        <div id="slot-change-title" style={{ fontSize: 15, fontWeight: 700, color: '#92400e', marginBottom: 12 }}>
          ⚠️ 청소 시간대를 바꿀까요?
        </div>
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
          {changes.map(change => (
            <div key={change.label} style={{ fontSize: 13, color: '#1a202c', lineHeight: 1.8 }}>
              {change.label} <b>{change.from}</b> → <b>{change.to}</b>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 13, color: '#4a5568', lineHeight: 1.7, marginBottom: 6 }}>바꾸면 이렇게 돼요</div>
        <ul style={{ fontSize: 13, color: '#4a5568', lineHeight: 1.7, margin: '0 0 10px', paddingLeft: 18 }}>
          <li>
            예약 캘린더에 막아 둔 <b>1년 치</b> 칸은 지금 시간대{currentSlot ? `(${currentSlot})` : ''} 그대로 남아요 — 담당자에게 새 시간대 칸이 열려 보일 수 있어요.
          </li>
          {checkoutChanged ? (
            <li>
              다음 예약 가져오기 때 다가오는 예약마다 <b>새 시각의 청소 일정이 하나 더</b> 생겨요. 있던 일정은 그대로라 같은 날 일정이 2개가 되고, 2주 안 일정은 바로 요청이 나가요.
            </li>
          ) : (
            <li>이미 만든 청소 일정은 옛 청소 시간 그대로예요. 새로 만드는 일정부터 바뀐 시간을 써요.</li>
          )}
        </ul>
        <div style={{ fontSize: 13, color: '#92400e', fontWeight: 600, lineHeight: 1.6, marginBottom: 18 }}>
          자동으로 정리되지 않아요 — 바꾼 뒤 막아 둔 칸과 청소 일정을 직접 정리해야 해요.
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" onClick={onCancel} style={{
            flex: 1, border: '1.5px solid #cbd5e0', borderRadius: 10, padding: '10px 0',
            background: '#fff', fontSize: 14, fontWeight: 600, color: '#4a5568', cursor: 'pointer', fontFamily: 'inherit',
          }}>취소</button>
          <button type="button" onClick={onConfirm} style={{
            flex: 1, border: '1.5px solid #b45309', borderRadius: 10, padding: '10px 0',
            background: '#d97706', fontSize: 14, fontWeight: 700, color: '#fff', cursor: 'pointer', fontFamily: 'inherit',
          }}>그래도 변경</button>
        </div>
      </div>
    </div>
  );
}
