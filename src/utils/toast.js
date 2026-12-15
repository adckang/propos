// ============================================================
// toast.js — Toast 알림 유틸리티 (alert() 대체)
// ============================================================

function ensureToastRoot() {
  let root = document.getElementById("toast-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "toast-root";
    root.className = "toast-wrap";
    document.body.appendChild(root);
  }
  return root;
}

// 서버 오류 문장에는 요청 번호(req_…)가 들어 있다 — 운영자가 적어 두고 원인을 찾을 수 있게 더 오래 띄운다(DEC-30)
const REQUEST_ID = /\breq_[0-9a-f]+/;
const showTime = (msg) => (REQUEST_ID.test(String(msg)) ? 10000 : 3000);

const Toast = {
  show(msg, type = "i", ms = showTime(msg)) {
    const el = document.createElement("div");
    el.className = "toast toast-" + type;
    el.textContent = msg;
    ensureToastRoot().appendChild(el);
    window.setTimeout(() => el.remove(), ms);
  },
  success(msg) {
    Toast.show(msg, "s");
  },
  error(msg) {
    Toast.show(msg, "e");
  },
  info(msg) {
    Toast.show(msg, "i");
  },
  warn(msg) {
    Toast.show(msg, "w");
  },
};

window.Toast = Toast;

export default Toast;
