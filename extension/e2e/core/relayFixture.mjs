import { spawn } from 'child_process';
import http from 'http';
import net from 'net';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

function findFreePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function probeHealth(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * 啟動本機 Syncine 中繼伺服器 (127.0.0.1 隨機閒置埠) 供實網 E2E 雙瀏覽器連線使用。
 * 完全不碰線上正式機，結束時保證優雅關閉。
 */
export async function startLocalRelay({ startupTimeoutMs = 10000 } = {}) {
  const serverEntry = path.join(REPO_ROOT, 'server', 'dist', 'index.js');
  if (!fs.existsSync(serverEntry)) {
    throw new Error(`找不到編譯後的伺服器入口 (${serverEntry})，請先於 server/ 執行 npm run build`);
  }

  const port = await findFreePort('127.0.0.1');
  const serverUrl = `http://127.0.0.1:${port}`;
  const healthUrl = `${serverUrl}/health`;

  const logs = [];
  const child = spawn(process.execPath, [serverEntry], {
    cwd: path.join(REPO_ROOT, 'server'),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'development',
      CORS_ORIGIN: '*',
      LOG_LEVEL: 'warn'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const pushLog = (chunk) => {
    const line = String(chunk || '').trim();
    if (!line) return;
    logs.push(line);
    if (logs.length > 50) logs.shift();
  };
  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);

  let exitedEarly = false;
  child.once('exit', () => {
    exitedEarly = true;
  });

  const deadline = Date.now() + startupTimeoutMs;
  let ready = false;
  while (Date.now() < deadline && !exitedEarly) {
    if (await probeHealth(healthUrl)) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  if (!ready) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    throw new Error(`本機中繼伺服器啟動逾時 (${serverUrl})。最近日誌:\n${logs.join('\n')}`);
  }

  return {
    serverUrl,
    port,
    getLogs: () => [...logs],
    stop: async () => {
      if (child.exitCode !== null || child.killed) return;
      await new Promise((resolve) => {
        const forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 2000);
        child.once('exit', () => {
          clearTimeout(forceTimer);
          resolve();
        });
        try {
          child.kill('SIGTERM');
        } catch {
          clearTimeout(forceTimer);
          resolve();
        }
      });
    }
  };
}
