import { fetchIcalText } from "./icalProxy.js";
import { sendInternalError } from "./observability/httpBoundary.js";

function resolveStatusCode(error) {
  const message = String(error?.message || "");
  if (
    message === "url is required" ||
    message === "Invalid URL" ||
    message === "Only http/https URLs are allowed"
  ) {
    return 400;
  }
  if (message.startsWith("iCal upstream ")) {
    return 502;
  }
  return 500;
}

function sendText(res, statusCode, payload, contentType = "text/plain; charset=utf-8") {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "no-store");
  res.end(payload);
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

/** 400·502 는 우리가 정한 문장 그대로, 그 밖의 500 은 고정 문장 + 요청 번호(원인은 서버 로그에만 — 캘린더 주소가 섞일 수 있다) */
function sendIcalError(res, error) {
  const status = resolveStatusCode(error);
  if (status === 500) return sendInternalError(res, error, { service: "ical" });
  return sendJson(res, status, { error: error.message || "Unknown error" });
}

async function handleIcalRequest(urlValue) {
  return await fetchIcalText(urlValue);
}

export async function handleNodeIcalRequest(req, res) {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname !== "/api/ical") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const payload = await handleIcalRequest(url.searchParams.get("url"));
    sendText(res, 200, payload, "text/calendar; charset=utf-8");
  } catch (error) {
    sendIcalError(res, error);
  }
}

export async function handleVercelIcal(req, res) {
  try {
    if (req.method && req.method !== "GET") {
      res.setHeader("Allow", "GET");
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const payload = await handleIcalRequest(req.query?.url);
    sendText(res, 200, payload, "text/calendar; charset=utf-8");
  } catch (error) {
    sendIcalError(res, error);
  }
}
