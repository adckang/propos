/**
 * 퇴실(체크아웃) 시각·청소 시간 변경 재확인 — 순수 함수(화면 두 곳이 같이 쓴다: 대시보드 ⚙설정, 청소 관리 › 숙소 설정).
 *
 * 예약 캘린더의 청소 칸(블로커)은 하루 전체가 아니라 "퇴실 시각부터 청소 시간만큼"만 막는다. 매월 15일 작업이 1년 앞까지
 * 청소 없는 날을 막아 두므로(DEC-27), 이 둘을 바꾸면 이미 막아 둔 1년 치 칸이 옛 시간대로 남는다. 또 매일 예약 가져오기는 퇴실 시각을
 * 이 설정으로 만들므로, 체크아웃 시각을 바꾸면 다가오는 예약마다 새 시각의 청소 일정이 하나 더 생긴다(옛 일정은 그대로 — 같은 날 2개,
 * 2주 안이면 바로 요청). 청소 시간만 바꾸면 이미 만든 일정은 옛 청소 시간 그대로다. 어느 것도 자동으로 정리되지 않으니 저장 전에 한 번 더
 * 묻는다. 체크인 시각은 청소 칸·청소 일정에 쓰이지 않아 묻지 않는다.
 */

const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

/**
 * 저장하면 바뀌는 청소 시간대 항목.
 * @param {{ checkoutHour?: number, cleaningDurationHours?: number } | null} before 저장돼 있던 값(새 숙소면 null — 막아 둔 칸이 없으니 묻지 않는다)
 * @param {{ checkoutHour?: number, cleaningDurationHours?: number }} after 저장하려는 값(비었거나 숫자가 아니면 서버가 기존 값을 유지하므로 바뀌지 않는다)
 * @returns {{ key: 'checkoutHour'|'cleaningDurationHours', label: string, from: string, to: string }[]}
 */
export function cleaningSlotChanges(before, after) {
  if (!before) return [];
  const items = [
    { key: 'checkoutHour', label: '체크아웃 시각', unit: '시' },
    { key: 'cleaningDurationHours', label: '청소 시간', unit: '시간' },
  ];
  return items
    .filter(({ key }) => finite(before[key]) && finite(after?.[key]) && Number(before[key]) !== Number(after[key]))
    .map(({ key, label, unit }) => ({ key, label, from: `${Number(before[key])}${unit}`, to: `${Number(after[key])}${unit}` }));
}

/** 청소 칸 시간대 'H시~H시 M분' — 퇴실 시각부터 청소 시간만큼 (블로커와 같은 계산). 둘 중 하나라도 모르면 null */
export function cleaningSlotLabel(checkoutHour, cleaningDurationHours) {
  if (!finite(checkoutHour) || !finite(cleaningDurationHours)) return null;
  const startMin = Number(checkoutHour) * 60;
  const endMin = startMin + Math.round(Number(cleaningDurationHours) * 60);
  const fmt = min => `${Math.floor(min / 60)}시${min % 60 ? ` ${min % 60}분` : ''}`;
  return `${fmt(startMin)}~${fmt(endMin)}`;
}
