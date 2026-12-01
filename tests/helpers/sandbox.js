// TCR-04: 시험이 바꾼 전역 상태를 그 시험이 끝나면 되돌리는 공용 도우미.
// 시험 안에서 globalThis.fetch 나 process.env 를 직접 바꾸면 다음 시험으로 새어 나간다 — 이 도우미를 쓰면
// 시험이 끝날 때 원래 값으로 돌아간다. tests/helpers/isolationGuard.js 가 새는 것을 잡는다.
//
//   useFetch(t, async (url, init) => …)          가짜 fetch. 원래 것(운영 주소 차단 장치)으로 되돌린다
//   useEnv(t, { KEY: 'v', OTHER: undefined })     환경변수 설정·삭제. 원래 값(없었으면 삭제)으로 되돌린다
//   keepEnv(t, 'NODE_ENV', …)                     시험 중 라이브러리가 바꾸는 환경변수를 끝나면 원래대로
//   useGlobal(t, obj, 'name', value)              그 밖의 전역 값(console.error 등)
//   onCleanup(t, fn)                              위 도우미들과 같은 순서로 돌 정리 작업
//
// 한 시험 안에서 여러 번 써도 나중에 바꾼 것부터 되돌린다. t.after 는 등록한 순서대로 돌아서, 같은 값을
// 두 번 바꾸고 t.after 두 개로 되돌리면 첫 번째 것이 먼저 원래대로 돌린 뒤 두 번째 것이 중간 값으로 덮어쓴다.
// t 는 시험의 TestContext(beforeEach 가 받는 것도 같다).

const stacks = new WeakMap();

export function onCleanup(t, fn) {
  let stack = stacks.get(t);
  if (!stack) {
    stack = [];
    stacks.set(t, stack);
    t.after(async () => {
      while (stack.length) await stack.pop()();
    });
  }
  stack.push(fn);
}

export function useGlobal(t, target, key, value) {
  const had = Object.prototype.hasOwnProperty.call(target, key);
  const saved = target[key];
  target[key] = value;
  onCleanup(t, () => {
    if (had) target[key] = saved;
    else delete target[key];
  });
  return value;
}

export function useFetch(t, impl) {
  return useGlobal(t, globalThis, 'fetch', impl);
}

function rememberEnv(t, keys) {
  const saved = keys.map(key => [key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined]);
  onCleanup(t, () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

export function useEnv(t, vars) {
  rememberEnv(t, Object.keys(vars));
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
}

export function keepEnv(t, ...keys) {
  rememberEnv(t, keys);
}
