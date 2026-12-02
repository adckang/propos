// npm run verify:pr | verify:full (verify:all = verify:full)
//
// 단계 목록과 판정 규칙은 scripts/lib/verificationReport.mjs. 결과는 artifacts/verification 에
// summary.md(사람용)·summary.json(기계용)·단계별 로그로 남긴다.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  PROFILES, buildSummaryMarkdown, describeRun, isolatedEnv, judgeStep, parseNodeTestOutput, parsePlaywrightReport,
  readLatestLiveHaResult,
} from "./lib/verificationReport.mjs";

function formatTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join("-") + `_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function runStep(step, runDir, baseEnv) {
  return new Promise((resolve) => {
    const startedAt = new Date();
    const start = process.hrtime.bigint();
    const jsonReport = step.kind === "playwright" ? path.join(runDir, `${step.id}.json`) : null;
    const child = spawn(step.command, step.args, {
      cwd: process.cwd(),
      env: jsonReport ? { ...baseEnv, PLAYWRIGHT_JSON_OUTPUT_FILE: jsonReport } : baseEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let spawnError = null;

    const onChunk = (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
    };

    child.stdout.on("data", onChunk);
    child.stderr.on("data", onChunk);
    child.on("error", (error) => {
      spawnError = error;
    });

    child.on("close", async (code) => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      let counts = null;
      if (step.kind === "node-test") counts = parseNodeTestOutput(output);
      if (jsonReport) {
        try { counts = parsePlaywrightReport(JSON.parse(await readFile(jsonReport, "utf8"))); } catch { counts = null; }
      }
      const exitCode = spawnError ? 1 : (code ?? 1);
      const verdict = judgeStep({ kind: step.kind, exitCode, counts });
      if (spawnError) verdict.problems.unshift(`실행 실패: ${spawnError.message}`);
      resolve({
        ...step,
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs,
        exitCode,
        counts,
        status: verdict.status,
        problems: verdict.problems,
        output,
      });
    });
  });
}

async function writeRunArtifacts(runDir, latestDir, summary, steps) {
  for (const step of steps) {
    await writeFile(path.join(runDir, `${step.id}.log`), step.output, "utf8");
    await writeFile(path.join(latestDir, `${step.id}.log`), step.output, "utf8");
  }

  await writeSummary(runDir, summary, "../../");
  await writeSummary(latestDir, summary, "../");
}

async function writeSummary(dir, summary, liveReportPrefix) {
  await writeFile(path.join(dir, "summary.json"), JSON.stringify(summary, null, 2), "utf8");
  await writeFile(path.join(dir, "summary.md"), buildSummaryMarkdown(summary, { liveReportPrefix }), "utf8");
}

async function main() {
  const profile = process.argv[2];
  const baseDir = path.join(process.cwd(), "artifacts", "verification");
  const latestDir = path.join(baseDir, "latest");
  if (profile === "--refresh-summary") {
    const saved = await readFile(path.join(latestDir, "summary.json"), "utf8").catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (saved) {
      const summary = { ...JSON.parse(saved), liveHa: await readLatestLiveHaResult(baseDir) };
      await writeSummary(latestDir, summary, "../");
      console.log("artifacts/verification/latest/summary.md");
    } else {
      console.log("아직 격리 검증 결과가 없습니다. 다음 격리 검증 보고서에 실연동 결과가 표시됩니다.");
    }
    return;
  }
  if (!PROFILES[profile]) {
    console.error(`사용법: node scripts/run-verification.mjs <${Object.keys(PROFILES).join("|")}|--refresh-summary>`);
    process.exitCode = 2;
    return;
  }

  const startedAt = new Date();
  const runId = `${formatTimestamp(startedAt)}_${profile}`;
  const { env: baseEnv, removed } = isolatedEnv(process.env);
  if (removed.length) console.log(`[verify] 실연동 허락 값을 빼고 실행합니다: ${removed.join(", ")}`);
  // 기준 커밋은 시험을 돌리기 전 상태로 남긴다 — 도중에 커밋·되돌리기를 해도 무엇을 검증했는지 바뀌지 않게.
  const run = describeRun({ profile, env: baseEnv, removedLiveVars: removed });
  const runDir = path.join(baseDir, "history", runId);

  await mkdir(runDir, { recursive: true });
  await rm(latestDir, { recursive: true, force: true });
  await mkdir(latestDir, { recursive: true });

  const steps = [];
  for (const step of PROFILES[profile]) {
    console.log(`\n==> ${step.label}`);
    steps.push(await runStep(step, runDir, baseEnv));
  }

  const finishedAt = new Date();
  const summary = {
    runId,
    profile,
    run,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    status: steps.every((step) => step.status === "passed") ? "passed" : "failed",
    liveHa: await readLatestLiveHaResult(baseDir),
    steps: steps.map((step) => ({
      id: step.id,
      label: step.label,
      kind: step.kind,
      status: step.status,
      problems: step.problems,
      counts: step.counts,
      durationMs: step.durationMs,
      exitCode: step.exitCode,
      startedAt: step.startedAt,
      finishedAt: step.finishedAt,
    })),
  };

  await writeRunArtifacts(runDir, latestDir, summary, steps);

  console.log(`\n${buildSummaryMarkdown(summary)}`);
  console.log(`Verification summary saved to ${path.relative(process.cwd(), latestDir)}/summary.md`);
  console.log(`Verification history saved to ${path.relative(process.cwd(), runDir)}/summary.md`);

  if (summary.status !== "passed") {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
