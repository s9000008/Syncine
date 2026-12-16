import fs from 'fs';
import path from 'path';

const STATUS_BADGE = {
  PASS: '✅ PASS',
  FAIL: '❌ FAIL',
  'N/A': '➖ N/A',
  SKIPPED: '⏭️ SKIP',
  BLOCKED_GEO: '🌏 GEO',
  BLOCKED_BOT_CHECK: '🤖 BOT',
  BLOCKED_AUTH: '🔒 AUTH',
  BLOCKED_DRM: '🛡️ DRM'
};

function fmtBadge(status) {
  return STATUS_BADGE[status] || status || '-';
}

/**
 * 計算單一平台測試案例的總體狀態
 */
export function computeOverallStatus(steps) {
  const vals = Object.values(steps || {}).map((s) => s?.status);
  if (vals.includes('FAIL')) return 'FAIL';
  const blocked = vals.find((v) => typeof v === 'string' && v.startsWith('BLOCKED_'));
  if (blocked) return blocked;
  if (vals.includes('PASS')) return 'PASS';
  return 'SKIPPED';
}

/**
 * 在終端機列印整齊的支援度矩陣表
 */
export function printConsoleSummary(report) {
  console.log('\n================================================================================');
  console.log(`📊 Syncine 免費網站實網自動化 E2E 支援度矩陣 (${report.meta.extensionVersion} | Chrome: ${report.meta.chromeSource})`);
  console.log('================================================================================');
  const header =
    'Platform'.padEnd(12) +
    'Mode'.padEnd(8) +
    'Tier'.padEnd(10) +
    'L1'.padEnd(9) +
    'L2'.padEnd(9) +
    'L3'.padEnd(9) +
    'L4'.padEnd(9) +
    'L5'.padEnd(9) +
    'L6'.padEnd(9) +
    'L7'.padEnd(9) +
    'Overall';
  console.log(header);
  console.log('-'.repeat(header.length + 10));

  for (const r of report.results) {
    const short = (st) => {
      if (!st) return '-';
      if (st === 'PASS') return 'PASS';
      if (st === 'FAIL') return 'FAIL';
      if (st === 'N/A') return 'N/A';
      if (st === 'SKIPPED') return 'SKIP';
      if (st === 'BLOCKED_BOT_CHECK') return 'BLK:BOT';
      if (st === 'BLOCKED_GEO') return 'BLK:GEO';
      if (st === 'BLOCKED_AUTH') return 'BLK:AUTH';
      if (st === 'BLOCKED_DRM') return 'BLK:DRM';
      return st.slice(0, 8);
    };
    const row =
      String(r.platformId).padEnd(12) +
      String(r.mode).padEnd(8) +
      String(r.supportTier).padEnd(10) +
      short(r.steps.L1?.status).padEnd(9) +
      short(r.steps.L2?.status).padEnd(9) +
      short(r.steps.L3?.status).padEnd(9) +
      short(r.steps.L4?.status).padEnd(9) +
      short(r.steps.L5?.status).padEnd(9) +
      short(r.steps.L6?.status).padEnd(9) +
      short(r.steps.L7?.status).padEnd(9) +
      r.overall;
    console.log(row);
  }

  console.log('================================================================================');
  console.log(
    `總計: ${report.summary.total} 案例 | PASS: ${report.summary.passed} | FAIL: ${report.summary.failed} | BLOCKED: ${report.summary.blocked} | 耗時: ${(report.meta.durationMs / 1000).toFixed(1)}s`
  );
  console.log(`報表路徑: ${report.meta.markdownReportPath}`);
  console.log('================================================================================\n');
}

/**
 * 產出脫敏 JSON 與 Markdown 報表至 extension/e2e-reports/
 */
export function writeReports(reportDir, report) {
  fs.mkdirSync(reportDir, { recursive: true });
  const jsonPath = path.join(reportDir, 'latest-report.json');
  const mdPath = path.join(reportDir, 'latest-report.md');

  report.meta.jsonReportPath = jsonPath;
  report.meta.markdownReportPath = mdPath;

  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');

  const lines = [];
  lines.push(`# Syncine 免費網站實網自動化 E2E 驗證報表`);
  lines.push('');
  lines.push(`- **執行時間**: ${report.meta.timestamp}`);
  lines.push(`- **擴充套件版本**: ${report.meta.extensionVersion}`);
  lines.push(`- **瀏覽器核心**: ${report.meta.chromeSource} (${report.meta.headless ? 'Headless' : 'Headed'})`);
  lines.push(`- **總耗時**: ${(report.meta.durationMs / 1000).toFixed(1)}s`);
  lines.push(
    `- **結果統計**: 總計 ${report.summary.total} ｜ ✅ PASS: ${report.summary.passed} ｜ ❌ FAIL: ${report.summary.failed} ｜ ⚠️ BLOCKED: ${report.summary.blocked}`
  );
  lines.push('');
  lines.push('## 同步支援度矩陣 (L1 ~ L7)');
  lines.push('');
  lines.push('| 平台 | 模式 | 分級 | L1 辨識注入 | L2 掛載入房 | L3 Play/Pause | L4 Seek | L5 倍速 | L6 心跳容差 | L7 上下一集 | 總評 | 耗時 |');
  lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |');

  for (const r of report.results) {
    lines.push(
      `| **${r.platformName}** (\`${r.platformId}\`) | \`${r.mode}\` | \`${r.supportTier}\` | ${fmtBadge(r.steps.L1?.status)} | ${fmtBadge(r.steps.L2?.status)} | ${fmtBadge(r.steps.L3?.status)} | ${fmtBadge(r.steps.L4?.status)} | ${fmtBadge(r.steps.L5?.status)} | ${fmtBadge(r.steps.L6?.status)} | ${fmtBadge(r.steps.L7?.status)} | **${fmtBadge(r.overall)}** | ${(r.durationMs / 1000).toFixed(1)}s |`
    );
  }

  lines.push('');
  lines.push('## 各平台詳細診斷紀錄');
  lines.push('');
  for (const r of report.results) {
    lines.push(`### ${r.platformName} (\`${r.platformId}\` / \`${r.mode}\`) — ${fmtBadge(r.overall)}`);
    lines.push(`- **測試網址（已脫敏）**: \`${r.testedUrl || 'N/A'}\``);
    lines.push(`- **Popup 模式**: \`${r.popupMode || 'N/A'}\` | **Syncine Console 錯誤數**: ${r.syncineErrorCount ?? 0}`);
    for (const key of ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7']) {
      const st = r.steps[key];
      if (!st) continue;
      lines.push(`  - **${key}**: ${fmtBadge(st.status)} — ${st.detail || ''}`);
    }
    if (r.recordingPath) {
      lines.push(`- **實況錄影留存**: \`${r.recordingPath}\``);
    }
    if (r.screenshots && r.screenshots.length > 0) {
      lines.push(`- **診斷截圖**:`);
      for (const s of r.screenshots) {
        lines.push(`  - \`${s}\``);
      }
    }
    if (r.syncineErrors && r.syncineErrors.length > 0) {
      lines.push(`- **Syncine 錯誤訊息**:`);
      for (const err of r.syncineErrors) {
        lines.push(`  - \`${err}\``);
      }
    }
    lines.push('');
  }

  fs.writeFileSync(mdPath, lines.join('\n'), 'utf8');
  return { jsonPath, mdPath };
}
