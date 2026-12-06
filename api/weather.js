import { fetchWeather } from '../server/weatherService.js';
import { DependencyError } from "../src/domain/appError.js";
import { sendInternalError, withErrorBoundary } from "../server/observability/httpBoundary.js";

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

async function handler(req, res) {
  const district = req.query?.district;
  if (!district) { sendJson(res, 400, { error: 'district required' }); return; }

  try {
    const result = await fetchWeather(district, process.env.PROPOS_KMA_API_KEY ?? null);
    if (result.error) { sendJson(res, result.status ?? 500, { error: result.error }); return; }
    sendJson(res, 200, result.data);
  } catch (err) {
    // 바깥 서비스 오류 문장은 응답에 싣지 않는다(로그인 없이 열린 경로) — 원인은 서버 로그에만
    sendInternalError(res, new DependencyError("UPSTREAM_BAD_RESPONSE", undefined, {
      status: 502, publicMessage: "날씨 정보를 가져오지 못했어요", cause: err,
    }));
  }
}

export default withErrorBoundary("weather", handler);
