/**
 * 自架伺服器網址正規化與安全驗證工具
 * 僅允許 http:// 與 https://，阻斷危險協定與內嵌帳密憑證，並去除 query / hash 與尾端斜線。
 */

export const CUSTOM_IP_TEST_COOLDOWN_MS = 15_000;
export const CUSTOM_IP_TEST_TIMEOUT_MS = 5_000;
export const CUSTOM_IP_TEST_COOLDOWN_STORAGE_KEY = 'syncine_custom_ip_test_cooldown_until';

function isLocalOrPrivateHost(input: string): boolean {
  const hostPart = input.split('/')[0].toLowerCase();
  const hostWithoutPort = hostPart.startsWith('[')
    ? hostPart.slice(0, hostPart.indexOf(']') + 1)
    : hostPart.split(':')[0];

  if (
    hostWithoutPort === 'localhost' ||
    hostWithoutPort === '127.0.0.1' ||
    hostWithoutPort === '0.0.0.0' ||
    hostWithoutPort === '[::1]'
  ) {
    return true;
  }

  // RFC1918 私有 IPv4 或一般裸 IPv4 位址預設採用 http://
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostWithoutPort)) {
    return true;
  }

  return false;
}

export function normalizeCustomServerUrl(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let candidate = trimmed;
  if (candidate.includes('://')) {
    if (!/^https?:\/\//i.test(candidate)) return null;
  } else {
    // 阻斷如 javascript:alert(1)、file:、data: 等非 http/https 協定，但放行 host:port 格式
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$))/.test(candidate)) {
      return null;
    }
    const scheme = isLocalOrPrivateHost(candidate) ? 'http://' : 'https://';
    candidate = `${scheme}${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    if (parsed.username || parsed.password) return null;

    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}
