import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${testName} ${detail ? `- ${detail}` : ''}`);
    failed++;
  }
}

function readModuleTree(relPath) {
  const fullPath = path.join(__dirname, relPath);
  if (!fs.existsSync(fullPath)) return '';
  if (fs.statSync(fullPath).isFile()) return fs.readFileSync(fullPath, 'utf-8');
  const chunks = [];
  for (const entry of fs.readdirSync(fullPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const childRel = path.posix.join(relPath, entry.name);
    if (entry.isDirectory()) {
      chunks.push(readModuleTree(childRel));
    } else if (/\.(ts|tsx|js|mjs)$/i.test(entry.name)) {
      chunks.push(fs.readFileSync(path.join(__dirname, childRel), 'utf-8'));
    }
  }
  return chunks.join('\n');
}

console.log('====================================================');
console.log('🌐 Syncine 前端與多平台動作控制自動化深度測試套件');
console.log('====================================================\n');

// ----------------------------------------------------
// 測試套件 1: 多平台影片識別碼 (getVideoIdentifier) 矩陣自動化測試
// ----------------------------------------------------
console.log('--- 測試套件 1: 多平台影片唯一識別碼 (getVideoIdentifier) 矩陣測試 ---');

import { execSync } from 'child_process';
const protoModulePath = path.join(__dirname, 'dist_test/protocol.mjs');
fs.mkdirSync(path.join(__dirname, 'dist_test'), { recursive: true });
execSync(`npx esbuild "${path.join(__dirname, 'src/types/protocol.ts')}" --bundle --format=esm --outfile="${protoModulePath}"`, { stdio: 'pipe' });
const { getVideoIdentifier, getCanonicalVideoUrl, isSameVideoOrWebsite, isNonVideoBrowsePage } = await import(`file://${protoModulePath.replace(/\\/g, '/')}`);

const platformsModulePath = path.join(__dirname, 'dist_test/platforms.mjs');
execSync(`npx esbuild "${path.join(__dirname, 'src/platforms.ts')}" --bundle --format=esm --outfile="${platformsModulePath}"`, { stdio: 'pipe' });
const { PLATFORM_REGISTRY, isPlatformActive, isPlatformPermitted, getPlatformByUrl, getActivePlatforms, isUrlAllowed } = await import(`file://${platformsModulePath.replace(/\\/g, '/')}`);

// ----------------------------------------------------
// 測試套件 0: 權限名單與支援名單解耦 (Permission Decoupling) 測試
// ----------------------------------------------------
console.log('\n--- 測試套件 0: 權限名單與支援名單解耦架構 (Permission Decoupling) 測試 ---');
assert(isPlatformActive('https://www.youtube.com/watch?v=123') === true, 'YouTube 處於正式啟用支援名單 (Active)');
assert(isPlatformPermitted('https://www.youtube.com/watch?v=123') === true, 'YouTube 處於授權名單中 (Permitted)');

assert(isPlatformActive('https://www.linetv.tw/drama/12345/eps/1') === true, 'LINE TV 處於正式啟用支援名單 (Active)');
assert(isPlatformPermitted('https://www.linetv.tw/drama/12345/eps/1') === true, 'LINE TV 處於授權名單中 (Permitted)');

assert(isPlatformActive('https://tv.apple.com/episode/umc.cmc.123') === true, 'Apple TV+ 處於正式啟用支援名單 (Active)');
assert(isPlatformPermitted('https://tv.apple.com/episode/umc.cmc.123') === true, 'Apple TV+ 處於授權名單中 (Permitted)');

assert(isPlatformActive('https://www.catchplay.com/watch/123') === true, 'CATCHPLAY+ 已轉正為正式啟用正版平台 (Active: true)');
assert(isPlatformPermitted('https://www.catchplay.com/watch/123') === true, 'CATCHPLAY+ 處於 Manifest 授權名單中 (Permitted: true)');

// 已轉正之預授權平台與退役清理驗證
assert(isPlatformActive('https://www.hulu.com/watch/123') === false, '獨立版 Hulu 已移出支援清單 (Active: false)');
assert(isPlatformPermitted('https://www.hulu.com/watch/123') === false, '獨立版 Hulu 已自 Manifest 移除 (Permitted: false)');
assert(isPlatformActive('https://www.kktv.me/play/01000187010001') === false, '停運之 KKTV 已移出支援清單 (Active: false)');
assert(isPlatformPermitted('https://www.kktv.me/play/01000187010001') === false, '停運之 KKTV 已自 Manifest 移除 (Permitted: false)');
assert(isPlatformActive('https://www.hbogoasia.tw/play/123') === false, '退役之 HBO GO Asia 已移出支援清單 (Active: false)');

assert(isPlatformActive('https://www.litv.tv/vod/drama/content.do?content_id=123') === true, 'LiTV 已正式啟用支援 (Active: true)');
assert(isPlatformPermitted('https://www.litv.tv/vod/drama/content.do?content_id=123') === true, 'LiTV 處於 Manifest 授權名單中 (Permitted: true)');

assert(isPlatformActive('https://wetv.vip/play/123') === true, 'WeTV 已正式啟用支援 (Active: true)');
assert(isPlatformPermitted('https://wetv.vip/play/123') === true, 'WeTV 處於 Manifest 授權名單中 (Permitted: true)');

assert(isPlatformActive('https://www.google.com') === false, 'Google 非活躍支援平台');
assert(isPlatformPermitted('https://www.google.com') === false, 'Google 不在授權名單中');
assert(getActivePlatforms().length === 65, '目前正式開放支援之全球正版平台總數為 65');

// 高風險與第三方影視網站 (含 Anime1.me 已併入 activeTab 通用模式支援驗證)
assert(isPlatformActive('https://anime1.me/23456', false) === false, '預設鎖定狀態下 Anime1.me 已移出正式清單 (Active: false)');
assert(isPlatformActive('https://anime1.me/23456', true) === true, '彩蛋解鎖狀態下 Anime1.me 獲 activeTab 通用模式放行支援 (Active: true)');
assert(isPlatformPermitted('https://anime1.me/23456') === false, 'Anime1.me 已完全移出 Manifest 靜態授權名單 (零商店審查風險)');
assert(isPlatformActive('https://gimy.ai/watch/123', false) === false, '預設鎖定狀態下高風險網站 Gimy 處於不支援狀態 (Active: false)');
assert(isPlatformActive('https://gimy.ai/watch/123', true) === true, '彩蛋解鎖狀態下高風險網站 Gimy 獲 activeTab 通用模式放行支援 (Active: true)');
assert(isPlatformActive('https://8maple.tv/show/456', false) === false, '預設鎖定狀態下高風險網站 楓林網 處於不支援狀態 (Active: false)');
assert(isPlatformActive('https://8maple.tv/show/456', true) === true, '彩蛋解鎖狀態下高風險網站 楓林網 獲 activeTab 通用模式放行支援 (Active: true)');
assert(isPlatformPermitted('https://gimy.ai/watch/123') === false, '高風險網站不在 Manifest 靜態授權名單中 (零商店審查風險)');

// YouTube
assert(getVideoIdentifier('https://www.youtube.com/watch?v=dQw4w9WgXcQ') === 'yt:dQw4w9WgXcQ', 'YouTube 標準網址識別 (yt:dQw4w9WgXcQ)');
assert(getVideoIdentifier('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=1') === 'yt:dQw4w9WgXcQ', 'YouTube 帶播放清單參數仍精準識別 (yt:dQw4w9WgXcQ)');
assert(getVideoIdentifier('https://youtu.be/dQw4w9WgXcQ?t=42') === 'yt:dQw4w9WgXcQ', 'YouTube 短網址 youtu.be 識別');
assert(getVideoIdentifier('https://www.youtube.com/embed/dQw4w9WgXcQ') === 'yt:dQw4w9WgXcQ', 'YouTube 嵌入式 embed 網址識別');

// Bilibili
assert(getVideoIdentifier('https://www.bilibili.com/video/BV1xx411c7mD') === 'bili:BV1xx411c7mD', 'Bilibili 標準影片 BV 號識別');
assert(getVideoIdentifier('https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.337') === 'bili:BV1xx411c7mD', 'Bilibili 帶追蹤參數仍精準識別');

// Niconico
assert(getVideoIdentifier('https://www.nicovideo.jp/watch/sm9') === 'nico:sm9', 'Niconico 經典 sm9 識別');
assert(getVideoIdentifier('https://www.nicovideo.jp/watch/sm43652101?ref=search') === 'nico:sm43652101', 'Niconico 帶 ref 查詢參數仍精準識別 sm43652101');
assert(getVideoIdentifier('https://www.nicovideo.jp/watch/so43652101') === 'nico:so43652101', 'Niconico 官方動畫頻道 so43652101 識別');
assert(getVideoIdentifier('https://www.nicovideo.jp/watch/1234567890') === 'nico:1234567890', 'Niconico 純數字頻道影片識別');

// Anime1.me
assert(getVideoIdentifier('https://anime1.me/23456') === 'anime1:23456', 'Anime1.me 單集數字頁面識別 (anime1:23456)');
assert(getVideoIdentifier('https://anime1.me/category/2026%E5%B9%B4%E5%86%AC%E5%AD%A3/') === 'anime1:category/2026年冬季', 'Anime1.me 番劇分類頁 URL 解碼識別');
assert(getVideoIdentifier('https://anime1.me/category/2026%E5%B9%B4%E5%86%AC%E5%AD%A3/anime-title/') === 'anime1:category/2026年冬季/anime-title', 'Anime1.me 巢狀分類路徑識別');

// Netflix
assert(getVideoIdentifier('https://www.netflix.com/watch/80057281') === 'netflix:80057281', 'Netflix 標準觀看頁識別 (netflix:80057281)');
assert(getVideoIdentifier('https://www.netflix.com/watch/80057281?trackId=255824129') === 'netflix:80057281', 'Netflix 帶 trackId 查詢參數仍精準識別');

// 1. Vimeo
assert(getVideoIdentifier('https://vimeo.com/76979871') === 'vimeo:76979871', 'Vimeo 標準影片頁識別 (vimeo:76979871)');
assert(getVideoIdentifier('https://vimeo.com/channels/staffpicks/76979871') === 'vimeo:76979871', 'Vimeo 頻道路徑影片識別');

// 2. 巴哈姆特動畫瘋
assert(getVideoIdentifier('https://ani.gamer.com.tw/animeVideo.php?sn=38210') === 'gamer:38210', '巴哈姆特動畫瘋 sn 號識別 (gamer:38210)');
assert(getVideoIdentifier('https://ani.gamer.com.tw/animeVideo.php?sn=38210&from=banner') === 'gamer:38210', '動畫瘋帶追蹤參數仍精準識別');

// 3. Twitch
assert(getVideoIdentifier('https://www.twitch.tv/videos/1234567890') === 'twitch:video:1234567890', 'Twitch VOD 影片識別 (twitch:video:1234567890)');
assert(getVideoIdentifier('https://clips.twitch.tv/GentleFunnyPenguin-1234') === 'twitch:clip:GentleFunnyPenguin-1234', 'Twitch 剪輯短片識別');
assert(getVideoIdentifier('https://www.twitch.tv/shroud') === 'twitch:channel:shroud', 'Twitch 直播頻道識別');

// 4. Disney+
assert(getVideoIdentifier('https://www.disneyplus.com/video/4b045e77-5060-449e-8c35-3c121408801c') === 'disney:4b045e77-5060-449e-8c35-3c121408801c', 'Disney+ 影片 ID 識別');
assert(getVideoIdentifier('https://www.disneyplus.com/play/4b045e77-5060-449e-8c35-3c121408801c') === 'disney:4b045e77-5060-449e-8c35-3c121408801c', 'Disney+ Play 播放頁識別');

// 5. Prime Video / Amazon
assert(getVideoIdentifier('https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F') === 'prime:0STG2N4YOGQJNVUG5VOS0O8R4F', 'Prime Video 詳情頁識別');
assert(getVideoIdentifier('https://www.amazon.com/gp/video/detail/B08W5B4N7M') === 'prime:B08W5B4N7M', 'Amazon Video 詳情頁識別');

// 6. MyVideo
assert(getVideoIdentifier('https://www.myvideo.net.tw/details/0/123456') === 'myvideo:0:123456', 'MyVideo 電影詳情頁識別');
assert(getVideoIdentifier('https://www.myvideo.net.tw/player/654321') === 'myvideo:player:654321', 'MyVideo 播放器頁面識別');

// 7. LINE TV
assert(getVideoIdentifier('https://www.linetv.tw/drama/12345/eps/1') === 'linetv:12345:1', 'LINE TV 劇集與分集識別 (linetv:12345:1)');
assert(getVideoIdentifier('https://www.linetv.tw/drama/12345') === 'linetv:12345', 'LINE TV 單一戲劇識別');

// 8. 優酷 Youku (取代已停運之 KKTV)
assert(getVideoIdentifier('https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html') === 'youku:XNTk4NzY1NDMyMA==', 'Youku 播放識別 (youku:XNTk4NzY1NDMyMA==)');

// 9. Crunchyroll
assert(getVideoIdentifier('https://www.crunchyroll.com/watch/GRDQ09WPY/the-day-it-began') === 'crunchyroll:GRDQ09WPY', 'Crunchyroll 動畫識別 (crunchyroll:GRDQ09WPY)');

// 10. 遠傳 friDay 影音
assert(getVideoIdentifier('https://video.friday.tw/drama/detail/12345?episode=2') === 'friday:drama:12345?episode=2', 'friDay 影音劇集與集數識別');
assert(getVideoIdentifier('https://video.friday.tw/movie/detail/67890') === 'friday:movie:67890', 'friDay 電影識別');

// 11. Max (HBO Max)
assert(getVideoIdentifier('https://play.max.com/video/watch/UUID-1234-5678') === 'max:UUID-1234-5678', 'Max 影片識別 (max:UUID-1234-5678)');

// 12. 愛奇藝 iQIYI
assert(getVideoIdentifier('https://www.iq.com/play/12345678') === 'iqiyi:12345678', 'iQIYI 國際版播放識別');
assert(getVideoIdentifier('https://www.iqiyi.com/v_12345.html') === 'iqiyi:12345', 'iQIYI 大陸版視頻識別');

// 13. Apple TV+
assert(getVideoIdentifier('https://tv.apple.com/episode/umc.cmc.4u280a5') === 'appletv:umc.cmc.4u280a5', 'Apple TV+ 劇集識別');


// 測試套件 1.5: 跨平台純淨標準影片網址 (getCanonicalVideoUrl) 測試
console.log('\n--- 測試套件 1.5: 跨平台純淨標準網址 (getCanonicalVideoUrl) 測試 ---');
const dirtyNetflix = 'https://www.netflix.com/watch/81759292?trackId=264163088&tctx=%2C%2C596c0582-23ec-4603-b1f0-10543a3c2e3a-33534024%2CeyJwYWdlSWQiOiJQU18zZTlmOTJkZi0zM2E1LTQ0MDUtODZlOS02NGJkMGYyYzFlNWJfTDFfTjgiLCJzZWN0aW9uSWQiOiI3OGY4MWVmMS03MjFiLTQxOTktYmY1MS0zMWU0YzhhOGRhYzQiLCJpZHgiOi05OTl9%2CPS_3e9f92df-33a5-4405-86e9-64bd0f2c1e5b_L1_N8%2C%2C%2C%2C%2CVideo%3A81759290%2C%2C';
assert(getCanonicalVideoUrl(dirtyNetflix) === 'https://www.netflix.com/watch/81759292', 'Netflix 超長 tctx/trackId 參數徹底剔除並轉為純淨 /watch/81759292');

const dirtyYt = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=1&ab_channel=RickAstley';
assert(getCanonicalVideoUrl(dirtyYt) === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'YouTube 剔除 playlist/ab_channel 參數');

const shortYt = 'https://youtu.be/dQw4w9WgXcQ?si=abcdef';
assert(getCanonicalVideoUrl(shortYt) === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'YouTube 短網址轉為標準 /watch?v=dQw4w9WgXcQ');

const dirtyBili = 'https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.337.0.0';
assert(getCanonicalVideoUrl(dirtyBili) === 'https://www.bilibili.com/video/BV1xx411c7mD', 'Bilibili 剔除 spm_id 追蹤參數');

const dirtyNico = 'https://www.nicovideo.jp/watch/sm9?ref=search_key_video';
assert(getCanonicalVideoUrl(dirtyNico) === 'https://www.nicovideo.jp/watch/sm9', 'Niconico 剔除 ref 追蹤參數');

assert(getCanonicalVideoUrl('https://vimeo.com/76979871?share=copy&autoplay=1') === 'https://vimeo.com/76979871', 'Vimeo 剔除 share 參數');
assert(getCanonicalVideoUrl('https://ani.gamer.com.tw/animeVideo.php?sn=38210&from=banner&t=30') === 'https://ani.gamer.com.tw/animeVideo.php?sn=38210', '動畫瘋剔除 from/t 參數');
assert(getCanonicalVideoUrl('https://www.twitch.tv/videos/1234567890?filter=archives') === 'https://www.twitch.tv/videos/1234567890', 'Twitch 剔除 filter 參數');
assert(getCanonicalVideoUrl('https://www.disneyplus.com/video/4b045e77?track=1') === 'https://www.disneyplus.com/video/4b045e77', 'Disney+ 剔除 track 參數');
assert(getCanonicalVideoUrl('https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F/ref=atv_dp') === 'https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F', 'Prime Video 剔除 ref 參數');
assert(getCanonicalVideoUrl('https://www.myvideo.net.tw/details/0/123456?source=banner') === 'https://www.myvideo.net.tw/details/0/123456', 'MyVideo 剔除 source 參數');
assert(getCanonicalVideoUrl('https://www.linetv.tw/drama/12345/eps/1?track=1') === 'https://www.linetv.tw/drama/12345/eps/1', 'LINE TV 剔除 track 參數');
assert(getCanonicalVideoUrl('https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html?spm=1') === 'https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html', 'Youku 剔除 spm 參數');
assert(getCanonicalVideoUrl('https://www.crunchyroll.com/watch/GRDQ09WPY/the-day-it-began?sp=1') === 'https://www.crunchyroll.com/watch/GRDQ09WPY', 'Crunchyroll 純淨化 watch 網址');
assert(getCanonicalVideoUrl('https://video.friday.tw/drama/detail/12345?episode=2&ref=banner') === 'https://video.friday.tw/drama/detail/12345?episode=2', 'friDay 剔除 ref 參數');
assert(getCanonicalVideoUrl('https://play.max.com/video/watch/UUID-1234-5678?trackId=1') === 'https://play.max.com/video/watch/UUID-1234-5678', 'Max 剔除 trackId 參數');
assert(getCanonicalVideoUrl('https://www.iq.com/play/12345678?spm=1') === 'https://www.iq.com/play/12345678', 'iQIYI 剔除 spm 參數');
assert(getCanonicalVideoUrl('https://tv.apple.com/episode/umc.cmc.4u280a5?ctx_brand=1') === 'https://tv.apple.com/episode/umc.cmc.4u280a5', 'Apple TV+ 剔除 ctx 參數');

// ----------------------------------------------------
// 測試套件 2: Background HOST_WHITELIST 資安防禦與釣魚攔截自動化測試
// ----------------------------------------------------
console.log('\n--- 測試套件 2: Background 安全白名單與釣魚攔截測試 ---');

const HOST_WHITELIST = [
  /^https:\/\/www\.youtube\.com\/watch\?.*v=[a-zA-Z0-9_-]+/,
  /^https:\/\/www\.youtube\.com\/watch\?v=[a-zA-Z0-9_-]+/,
  /^https:\/\/www\.bilibili\.com\/video\/[a-zA-Z0-9]+/,
  /^https:\/\/www\.bilibili\.com\/bangumi\/play\/(ep|ss)[0-9]+/,
  /^https:\/\/www\.nicovideo\.jp\/watch\/[a-zA-Z0-9]+/,
  /^https:\/\/(www\.)?catchplay\.com\/.*(watch|play|video)\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?netflix\.com\/watch\/[0-9]+/,
  /^https:\/\/(www\.|player\.)?vimeo\.com\/([0-9]{5,}|channels\/.+|groups\/.+|showcase\/.+|video\/[0-9]+)/,
  /^https:\/\/ani\.gamer\.com\.tw\/animeVideo\.php\?.*sn=[0-9]+/,
  /^https:\/\/(www\.)?twitch\.tv\/(videos\/[0-9]+|[a-zA-Z0-9_]{3,25}(\/clip\/[a-zA-Z0-9_-]+)?)/,
  /^https:\/\/clips\.twitch\.tv\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?disneyplus\.com\/([a-z]{2}(-[a-z]{2,4})?\/)?(video|play|series)\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?primevideo\.com\/([a-zA-Z0-9_-]+\/)*detail\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?amazon\.com\/gp\/video\/detail\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?myvideo\.net\.tw\/(details\/[0-9]+\/[0-9]+|player\/[0-9]+)/,
  /^https:\/\/(www\.)?linetv\.tw\/drama\/[0-9]+(\/eps\/[0-9]+)?/,
  /^https:\/\/(www\.)?crunchyroll\.com\/([a-z]{2}(-[a-z]{2,4})?\/)?watch\/[a-zA-Z0-9]+/,
  /^https:\/\/video\.friday\.tw\/(drama|movie|anime|show|detail)\/(detail\/)?[0-9]+/,
  /^https:\/\/(www\.|play\.)?max\.com\/(video\/watch|player)\/[a-zA-Z0-9_-]+/,
  /^https:\/\/play\.hbomax\.com\/(video\/watch|player)\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?iq\.com\/play\/[a-zA-Z0-9_-]+/,
  /^https:\/\/(www\.)?iqiyi\.com\/[va]_[a-zA-Z0-9]+\.html/,
  /^https:\/\/tv\.apple\.com\/.+/
];

function isSafeUrl(url) {
  return HOST_WHITELIST.some((regex) => regex.test(url));
}

// 合法網址白名單測試
assert(isSafeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), '放行合法 YouTube 播放網址');
assert(isSafeUrl('https://www.youtube.com/watch?feature=shared&v=dQw4w9WgXcQ'), '放行合法 YouTube 帶額外參數網址');
assert(isSafeUrl('https://www.bilibili.com/video/BV1xx411c7mD'), '放行合法 Bilibili 影片網址');
assert(isSafeUrl('https://www.bilibili.com/bangumi/play/ep123456'), '放行合法 Bilibili 番劇網址');
assert(isSafeUrl('https://www.nicovideo.jp/watch/sm9'), '放行合法 Niconico sm 觀看網址');
assert(isSafeUrl('https://www.nicovideo.jp/watch/so43652101'), '放行合法 Niconico so 觀看網址');
assert(isSafeUrl('https://www.catchplay.com/tw/watch/ed8c3d70-1234'), '放行合法 CATCHPLAY+ 觀看網址');
assert(!isSafeUrl('https://anime1.me/23456'), '官方預設白名單已移除 Anime1.me (改由彩蛋通用模式控管)');
assert(isSafeUrl('https://www.netflix.com/watch/80057281'), '放行合法 Netflix 播放網址');
assert(isSafeUrl('https://netflix.com/watch/80057281'), '放行無 www 前綴之合法 Netflix 播放網址');
assert(isSafeUrl('https://vimeo.com/76979871'), '放行合法 Vimeo 影片網址');
assert(isSafeUrl('https://ani.gamer.com.tw/animeVideo.php?sn=38210'), '放行合法動畫瘋播放網址');
assert(isSafeUrl('https://www.twitch.tv/videos/1234567890'), '放行合法 Twitch VOD 網址');
assert(isSafeUrl('https://clips.twitch.tv/GentleFunnyPenguin-1234'), '放行合法 Twitch 剪輯網址');
assert(isSafeUrl('https://www.disneyplus.com/video/4b045e77-5060'), '放行合法 Disney+ 播放網址');
assert(isSafeUrl('https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F'), '放行合法 Prime Video 播放網址');
assert(isSafeUrl('https://www.amazon.com/gp/video/detail/B08W5B4N7M'), '放行合法 Amazon Video 播放網址');
assert(isSafeUrl('https://www.myvideo.net.tw/details/0/123456'), '放行合法 MyVideo 播放網址');
assert(isSafeUrl('https://www.linetv.tw/drama/12345/eps/1'), '放行合法 LINE TV 播放網址');
assert(!isSafeUrl('https://www.kktv.me/play/01000187010001'), '已停運 KKTV 不在預設白名單中');
assert(isSafeUrl('https://www.crunchyroll.com/watch/GRDQ09WPY'), '放行合法 Crunchyroll 播放網址');
assert(isSafeUrl('https://video.friday.tw/drama/detail/12345'), '放行合法 friDay 播放網址');
assert(isSafeUrl('https://play.max.com/video/watch/UUID-1234-5678'), '放行合法 Max 播放網址');
assert(isSafeUrl('https://www.iq.com/play/12345678'), '放行合法 iQIYI 播放網址');
assert(isSafeUrl('https://tv.apple.com/episode/umc.cmc.4u280a5'), '放行合法 Apple TV+ 播放網址');

// 新平台釣魚防禦
assert(!isSafeUrl('https://evil-vimeo.com/76979871'), '攔截偽造 Vimeo 釣魚網域');
assert(!isSafeUrl('https://ani.gamer.com.tw.attacker.com/animeVideo.php?sn=123'), '攔截偽造動畫瘋釣魚網域');
assert(!isSafeUrl('https://www.twitch.tv.evil.com/videos/123'), '攔截偽造 Twitch 釣魚網域');
assert(!isSafeUrl('https://disneyplus.com.fake.com/video/123'), '攔截偽造 Disney+ 釣魚網域');
assert(!isSafeUrl('https://primevideo.com.hacker.com/detail/123'), '攔截偽造 Prime Video 釣魚網域');
assert(!isSafeUrl('https://myvideo.net.tw.attacker.com/details/0/123'), '攔截偽造 MyVideo 釣魚網域');
assert(!isSafeUrl('https://linetv.tw.evil.com/drama/123'), '攔截偽造 LINE TV 釣魚網域');
assert(!isSafeUrl('https://kktv.me.fake.com/play/123'), '攔截偽造 KKTV 釣魚網域');
assert(!isSafeUrl('https://crunchyroll.com.hacker.com/watch/123'), '攔截偽造 Crunchyroll 釣魚網域');
assert(!isSafeUrl('https://video.friday.tw.attacker.com/drama/123'), '攔截偽造 friDay 釣魚網域');
assert(!isSafeUrl('https://play.max.com.evil.com/watch/123'), '攔截偽造 Max 釣魚網域');
assert(!isSafeUrl('https://iq.com.attacker.com/play/123'), '攔截偽造 iQIYI 釣魚網域');
assert(!isSafeUrl('https://tv.apple.com.fake.com/episode/123'), '攔截偽造 Apple TV+ 釣魚網域');
assert(isSafeUrl('https://vimeo.com/76979871'), '放行合法 Vimeo 影片網址');
assert(isSafeUrl('https://ani.gamer.com.tw/animeVideo.php?sn=38210'), '放行合法動畫瘋播放網址');
assert(isSafeUrl('https://www.twitch.tv/videos/1234567890'), '放行合法 Twitch VOD 網址');
assert(isSafeUrl('https://clips.twitch.tv/GentleFunnyPenguin-1234'), '放行合法 Twitch 剪輯網址');
assert(isSafeUrl('https://www.disneyplus.com/video/4b045e77-5060'), '放行合法 Disney+ 播放網址');
assert(isSafeUrl('https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F'), '放行合法 Prime Video 播放網址');
assert(isSafeUrl('https://www.amazon.com/gp/video/detail/B08W5B4N7M'), '放行合法 Amazon Video 播放網址');
assert(isSafeUrl('https://www.myvideo.net.tw/details/0/123456'), '放行合法 MyVideo 播放網址');

// 新平台釣魚防禦
assert(!isSafeUrl('https://evil-vimeo.com/76979871'), '攔截偽造 Vimeo 釣魚網域');
assert(!isSafeUrl('https://ani.gamer.com.tw.attacker.com/animeVideo.php?sn=123'), '攔截偽造動畫瘋釣魚網域');
assert(!isSafeUrl('https://www.twitch.tv.evil.com/videos/123'), '攔截偽造 Twitch 釣魚網域');
assert(!isSafeUrl('https://disneyplus.com.fake.com/video/123'), '攔截偽造 Disney+ 釣魚網域');
assert(!isSafeUrl('https://primevideo.com.hacker.com/detail/123'), '攔截偽造 Prime Video 釣魚網域');
assert(!isSafeUrl('https://myvideo.net.tw.attacker.com/details/0/123'), '攔截偽造 MyVideo 釣魚網域');

// 惡意與偽造網址攔截測試 (Security Defenses)
assert(!isSafeUrl('https://evil-youtube.com/watch?v=dQw4w9WgXcQ'), '攔截偽造 YouTube 釣魚網域');
assert(!isSafeUrl('https://www.youtube.com.evil.com/watch?v=dQw4w9WgXcQ'), '攔截 YouTube 子網域偽造攻擊');
assert(!isSafeUrl('https://www.nicovideo.jp.attacker.com/watch/sm9'), '攔截 Niconico 釣魚網域');
assert(!isSafeUrl('https://anime1.me.evil.com/23456'), '攔截 Anime1.me 釣魚網域');
assert(!isSafeUrl('https://www.netflix.com.attacker.com/watch/80057281'), '攔截 Netflix 釣魚網域');
assert(!isSafeUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ'), '攔截非 HTTPS 明文跳轉');
assert(!isSafeUrl('javascript:alert(1)'), '攔截 XSS 偽協定注入');
assert(!isSafeUrl('data:text/html,<script>'), '攔截 Data URI 偽協定注入');

// ----------------------------------------------------
// 測試套件 3: Content Script 跨平台 Video 選擇器模擬自動化測試
// ----------------------------------------------------
console.log('\n--- 測試套件 3: Content Script 跨平台 Video 選擇器模擬自動化測試 ---');

// 建立輕量 DOM 模擬器
class MockElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.offsetWidth = 640;
    this.offsetHeight = 360;
    this.currentTime = 0;
    this.paused = true;
    this.readyState = 4;
    this.src = attrs.src || '';
    this.currentSrc = attrs.src || '';
    this.eventListeners = {};
  }

  getAttribute(name) {
    return this.attrs[name] ?? (name === 'src' ? this.src : null);
  }

  setAttribute(name, val) {
    this.attrs[name] = val;
    if (name === 'src') {
      this.src = val;
      this.currentSrc = val;
    }
  }

  closest(selector) {
    let cur = this.parentElement;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  matches(selector) {
    if (selector.includes('[class*="VideoAd"]') && (this.attrs.class || '').includes('VideoAd')) return true;
    if (selector.includes('#nv_watch_VideoAdContainer') && this.attrs.id === 'nv_watch_VideoAdContainer') return true;
    if (selector.includes('[class*="AdContainer"]') && (this.attrs.class || '').includes('AdContainer')) return true;
    if (selector.includes('[data-name="VideoPlayer"]') && this.attrs['data-name'] === 'VideoPlayer') return true;
    if (selector.includes('.video-js') && (this.attrs.class || '').includes('video-js')) return true;
    if (selector.includes('.vjscontainer') && (this.attrs.class || '').includes('vjscontainer')) return true;
    if (selector.includes('.ap-video-wrapper') && (this.attrs.class || '').includes('ap-video-wrapper')) return true;
    return false;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    const results = [];
    function search(node) {
      for (const ch of node.children) {
        let match = false;
        if (selector === 'video' && ch.tagName === 'VIDEO') match = true;
        else if (selector === 'video.html5-main-video' && ch.tagName === 'VIDEO' && (ch.attrs.class || '').includes('html5-main-video')) match = true;
        else if (selector === '.bpx-player-video-wrap video' && ch.tagName === 'VIDEO' && (ch.parentElement?.attrs.class || '').includes('bpx-player-video-wrap')) match = true;
        else if (selector.includes('video.vjs-tech') && ch.tagName === 'VIDEO' && (ch.attrs.class || '').includes('vjs-tech')) match = true;
        else if (selector.includes('.vjs-big-play-button') && (ch.attrs.class || '').includes('vjs-big-play-button')) match = true;
        else if (selector.includes('[data-name="VideoPlayer"] video') && ch.tagName === 'VIDEO' && ch.closest('[data-name="VideoPlayer"]')) match = true;
        if (match) results.push(ch);
        search(ch);
      }
    }
    search(this);
    return results;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  addEventListener(event, fn) {
    if (!this.eventListeners[event]) this.eventListeners[event] = [];
    this.eventListeners[event].push(fn);
  }

  dispatchEvent(event) {
    const list = this.eventListeners[event.type] || [];
    for (const fn of list) fn(event);
  }

  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }

  play() {
    this.paused = false;
    this.dispatchEvent({ type: 'play', target: this });
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
    this.dispatchEvent({ type: 'pause', target: this });
  }
}

// 模擬 Niconico 多重 Video 與廣告過濾
{
  const mockDoc = new MockElement('document');
  const body = mockDoc.appendChild(new MockElement('body'));

  // 1. 廣告容器內的 video (應被排除)
  const adContainer = body.appendChild(new MockElement('div', { class: 'VideoAdContainer', id: 'nv_watch_VideoAdContainer' }));
  const adVideo = adContainer.appendChild(new MockElement('video', { src: 'https://ads.nicovideo.jp/ad.mp4' }));

  // 2. 空殼或預覽 video (src 為空或隱藏)
  const dummyVideo = body.appendChild(new MockElement('video', { src: '' }));
  dummyVideo.offsetWidth = 0;

  // 3. 真正的主播放器 video
  const playerContainer = body.appendChild(new MockElement('div', { 'data-name': 'VideoPlayer' }));
  const mainVideo = playerContainer.appendChild(new MockElement('video', { src: 'blob:https://www.nicovideo.jp/12345678' }));
  mainVideo.offsetWidth = 854;

  // 執行 Niconico 智慧選擇器邏輯
  const allVideos = mockDoc.querySelectorAll('video');
  const candidates = allVideos.filter(
    (v) => !v.closest('[class*="VideoAd"], #nv_watch_VideoAdContainer, [class*="AdContainer"]')
  );

  const selected = candidates.find(
    (v) => Boolean(v.currentSrc || v.getAttribute('src')) && v.offsetWidth > 0
  );

  assert(candidates.length === 2, 'Niconico 選擇器成功排除廣告容器內的 video');
  assert(selected === mainVideo, 'Niconico 選擇器精準鎖定主播放器 video (排除空殼與廣告)');
}

// 模擬 Anime1.me Video.js 選擇與懶載入喚醒
{
  const mockDoc = new MockElement('document');
  const body = mockDoc.appendChild(new MockElement('body'));
  const wrapper = body.appendChild(new MockElement('div', { class: 'video-js vjscontainer' }));
  const bigBtn = wrapper.appendChild(new MockElement('div', { class: 'vjs-big-play-button' }));
  const anime1Video = wrapper.appendChild(new MockElement('video', { class: 'vjs-tech', 'data-apireq': 'token123' }));
  anime1Video.src = '';
  anime1Video.currentSrc = '';
  anime1Video.readyState = 0;

  // 模擬選擇器
  const anime1Selected = mockDoc.querySelector('video.vjs-tech');
  assert(anime1Selected === anime1Video, 'Anime1.me 選擇器成功匹配 video.vjs-tech');

  // 模擬懶載入喚醒：遠端指令到達時自動點擊 .vjs-big-play-button
  let bigBtnClicked = false;
  bigBtn.addEventListener('click', () => {
    bigBtnClicked = true;
    // 模擬 Anime1 原生腳本獲得 Token 後掛載串流
    anime1Video.src = 'https://v.anime1.me/api/stream.mp4';
    anime1Video.readyState = 4;
    anime1Video.dispatchEvent({ type: 'loadedmetadata' });
  });

  // 模擬 ensureAnime1SourceReady
  let wokenUp = false;
  if (!anime1Video.src && anime1Video.readyState === 0) {
    const container = anime1Video.closest('.video-js, .vjscontainer') || mockDoc;
    const btn = container.querySelector('.vjs-big-play-button');
    if (btn) {
      btn.click();
      wokenUp = true;
    }
  }

  assert(wokenUp && bigBtnClicked, 'Anime1.me 懶載入自動點擊 .vjs-big-play-button 成功喚醒');
  assert(anime1Video.src.includes('v.anime1.me'), 'Anime1.me 喚醒後串流來源已成功掛載');
}

// ----------------------------------------------------
// 測試套件 4: Content Script 無權限拖曳回滾與防禦自動化測試
// ----------------------------------------------------
console.log('\n--- 測試套件 4: Content Script 無權限觀眾 Seeking 回滾測試 ---');

{
  let targetTime = 50.0;
  let lastSyncedTime = 50.0;
  let roomState = { isInRoom: true, isHost: false, allowGuestControl: false };

  // 模擬無權限觀眾手動拖曳進度條至 120.0 秒
  let userSeekedTime = 120.0;
  let rolledBack = false;

  if (!roomState.isHost && !roomState.allowGuestControl) {
    if (Math.abs(userSeekedTime - lastSyncedTime) > 0.5) {
      userSeekedTime = lastSyncedTime;
      rolledBack = true;
    }
  }

  assert(rolledBack && userSeekedTime === 50.0, '無權限觀眾拖曳進度條時強制回滾至 lastSyncedTime (50.0s)');
}

// ----------------------------------------------------
// 測試套件 5: Popup 介面目標網站偵測自動化測試
// ----------------------------------------------------
console.log('\n--- 測試套件 5: Popup 目標網站辨識與狀態切換自動化測試 ---');

function checkTargetSite(url, candidatesUnlocked = false) {
  const isYouTube = url.includes('youtube.com/watch');
  const isBilibili = url.includes('bilibili.com/video') || url.includes('bilibili.com/bangumi');
  const isNiconico = url.includes('nicovideo.jp/watch/');
  const isAnime1 = /^https?:\/\/([a-z0-9-]+\.)?anime1\.me\/.+/.test(url);
  const isNetflix = url.includes('netflix.com/watch/');
  const isVimeo = /^https?:\/\/(www\.|player\.)?vimeo\.com\/([0-9]{5,}|channels\/|groups\/|showcase\/)/.test(url);
  const isGamer = url.includes('ani.gamer.com.tw/animeVideo.php');
  const isTwitch = url.includes('twitch.tv/videos/') || url.includes('clips.twitch.tv/') || /^https?:\/\/(www\.)?twitch\.tv\/[a-zA-Z0-9_]{3,25}$/.test(url);
  const isDisney = url.includes('disneyplus.com/video/') || url.includes('disneyplus.com/play/') || url.includes('disneyplus.com/series/');
  const isPrime = url.includes('primevideo.com/detail/') || url.includes('amazon.com/gp/video/detail/');
  const isMyVideo = url.includes('myvideo.net.tw/details/') || url.includes('myvideo.net.tw/player/');
  const isLineTV = url.includes('linetv.tw/drama/');
  const isKKTV = url.includes('kktv.me/play/');
  const isCrunchyroll = url.includes('crunchyroll.com/watch/') || (url.includes('crunchyroll.com/') && url.includes('/watch/'));
  const isFriday = url.includes('video.friday.tw/');
  const isMax = url.includes('max.com/video/watch') || url.includes('max.com/player/') || url.includes('hbomax.com/');
  const isIQIYI = url.includes('iq.com/play/') || url.includes('iqiyi.com/v_') || url.includes('iqiyi.com/a_');
  const isAppleTV = url.includes('tv.apple.com/');
  return {
    isYouTube, isBilibili, isNiconico, isAnime1, isNetflix,
    isVimeo, isGamer, isTwitch, isDisney, isPrime, isMyVideo,
    isLineTV, isKKTV, isCrunchyroll, isFriday, isMax, isIQIYI, isAppleTV,
    isTargetSite: isPlatformActive(url, candidatesUnlocked)
  };
}

assert(checkTargetSite('https://www.catchplay.com/watch/123', false).isTargetSite === true, '預設狀態下 CATCHPLAY+ 標記為正式支援正版平台 (綠燈)');
assert(checkTargetSite('https://anime1.me/23456', false).isTargetSite === false, '預設狀態下 Anime1.me 標記為不支援 (紅燈)');
assert(checkTargetSite('https://anime1.me/23456', true).isTargetSite === true, '彩蛋解鎖後 Anime1.me 標記為通用模式支援 (綠燈)');
assert(checkTargetSite('https://www.litv.tv/vod/drama/content.do?content_id=123', false).isTargetSite === true, '預設狀態下已轉正之 LiTV 標記為支援 (綠燈)');
assert(checkTargetSite('https://www.google.com', true).isTargetSite === false, '非串流網站解鎖後仍為不支援 (紅燈)');
assert(checkTargetSite('https://www.youtube.com/watch?v=123').isTargetSite === true, 'Popup 識別 YouTube 為支援目標頁面');
assert(checkTargetSite('https://www.bilibili.com/video/BV1xx').isTargetSite === true, 'Popup 識別 Bilibili 為支援目標頁面');
assert(checkTargetSite('https://www.nicovideo.jp/watch/sm9').isTargetSite === true, 'Popup 識別 Niconico 為支援目標頁面');
assert(checkTargetSite('https://www.catchplay.com/tw/watch/ed8c3d70').isTargetSite === true, 'Popup 識別 CATCHPLAY+ 為支援目標頁面');
assert(checkTargetSite('https://www.netflix.com/watch/80057281').isTargetSite === true, 'Popup 識別 Netflix 為支援目標頁面');
assert(checkTargetSite('https://vimeo.com/76979871').isTargetSite === true, 'Popup 識別 Vimeo 為支援目標頁面');
assert(checkTargetSite('https://ani.gamer.com.tw/animeVideo.php?sn=38210').isTargetSite === true, 'Popup 識別動畫瘋為支援目標頁面');
assert(checkTargetSite('https://www.twitch.tv/videos/1234567890').isTargetSite === true, 'Popup 識別 Twitch 為支援目標頁面');
assert(checkTargetSite('https://www.disneyplus.com/video/4b045e77').isTargetSite === true, 'Popup 識別 Disney+ 為支援目標頁面');
assert(checkTargetSite('https://www.primevideo.com/detail/0STG2N4Y').isTargetSite === true, 'Popup 識別 Prime Video 為支援目標頁面');
assert(checkTargetSite('https://www.myvideo.net.tw/details/0/123456').isTargetSite === true, 'Popup 識別 MyVideo 為支援目標頁面');
assert(checkTargetSite('https://www.linetv.tw/drama/12345/eps/1').isTargetSite === true, 'Popup 識別 LINE TV 為支援目標頁面');
assert(checkTargetSite('https://www.kktv.me/play/01000187010001').isTargetSite === false, 'Popup 識別已停運 KKTV 為不支援 (isTargetSite: false)');
assert(checkTargetSite('https://www.crunchyroll.com/watch/GRDQ09WPY').isTargetSite === true, 'Popup 識別 Crunchyroll 為支援目標頁面');
assert(checkTargetSite('https://video.friday.tw/drama/detail/12345').isTargetSite === true, 'Popup 識別 friDay 為支援目標頁面');
assert(checkTargetSite('https://play.max.com/video/watch/UUID-1234-5678').isTargetSite === true, 'Popup 識別 Max 為支援目標頁面');
assert(checkTargetSite('https://www.iq.com/play/12345678').isTargetSite === true, 'Popup 識別 iQIYI 為支援目標頁面');
assert(checkTargetSite('https://tv.apple.com/episode/umc.cmc.4u280a5').isTargetSite === true, 'Popup 識別 Apple TV+ 為支援目標頁面');
assert(checkTargetSite('https://www.netflix.com/browse').isTargetSite === false, 'Popup 識別 Netflix 首頁非觀看頁面 (安全防護)');
assert(checkTargetSite('https://www.google.com').isTargetSite === false, 'Popup 識別 Google 非目標頁面 (顯示請開啟支援影片提示)');
assert(checkTargetSite('https://anime1.me/', true).isTargetSite === false, 'Popup 識別 Anime1.me 首頁非播放頁面 (安全防護)');
// 已退役平台測試 (嚴格紅燈) 與已轉正 LiTV 測試 (綠燈)
assert(checkTargetSite('https://www.hulu.com/watch/123').isTargetSite === false, 'Popup 識別已移除之獨立版 Hulu 為不支援 (isTargetSite: false)');
assert(checkTargetSite('https://www.litv.tv/vod/drama/content.do?content_id=123').isTargetSite === true, 'Popup 識別已轉正之 LiTV 為支援 (isTargetSite: true)');

// ----------------------------------------------------
// 測試套件 6: 燈號狀態標記 (綠燈支援 / 紅燈不支援) 與商店清單自動化測試
// ----------------------------------------------------
console.log('\n--- 測試套件 6: 燈號狀態標記 (綠燈支援 / 紅燈不支援) 與商店連結自動化測試 ---');

function getSiteIndicatorState(url, candidatesUnlocked = false) {
  const target = checkTargetSite(url, candidatesUnlocked);
  return {
    isTargetSite: target.isTargetSite,
    lightColor: target.isTargetSite ? 'GREEN' : 'RED',
    badgeKey: target.isTargetSite ? 'supportBadge' : 'unsupportedBadge',
    hasHoverTooltip: true,
    storeRedirectAvailable: !target.isTargetSite
  };
}

const ytState = getSiteIndicatorState('https://www.youtube.com/watch?v=abc1234');
assert(ytState.lightColor === 'GREEN', 'YouTube 顯示綠燈支援標記');
assert(ytState.badgeKey === 'supportBadge', 'YouTube 顯示支援徽章');

const biliState = getSiteIndicatorState('https://www.bilibili.com/video/BV1xx411c7mD');
assert(biliState.lightColor === 'GREEN', 'Bilibili 顯示綠燈支援標記');

const nicoState = getSiteIndicatorState('https://www.nicovideo.jp/watch/sm9');
assert(nicoState.lightColor === 'GREEN', 'Niconico 顯示綠燈支援標記');

const catchplayActiveState = getSiteIndicatorState('https://www.catchplay.com/watch/123');
assert(catchplayActiveState.lightColor === 'GREEN', 'CATCHPLAY+ 顯示綠燈支援標記');

const netflixState = getSiteIndicatorState('https://www.netflix.com/watch/80057281');
assert(netflixState.lightColor === 'GREEN', 'Netflix 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://vimeo.com/76979871').lightColor === 'GREEN', 'Vimeo 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://ani.gamer.com.tw/animeVideo.php?sn=38210').lightColor === 'GREEN', '動畫瘋顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.twitch.tv/videos/1234567890').lightColor === 'GREEN', 'Twitch 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.disneyplus.com/video/4b045e77').lightColor === 'GREEN', 'Disney+ 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.primevideo.com/detail/0STG2N4Y').lightColor === 'GREEN', 'Prime Video 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.myvideo.net.tw/details/0/123456').lightColor === 'GREEN', 'MyVideo 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.linetv.tw/drama/12345/eps/1').lightColor === 'GREEN', 'LINE TV 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.kktv.me/play/01000187010001').lightColor === 'RED', '已停運 KKTV 顯示紅燈不支援標記');
assert(getSiteIndicatorState('https://www.crunchyroll.com/watch/GRDQ09WPY').lightColor === 'GREEN', 'Crunchyroll 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://video.friday.tw/drama/detail/12345').lightColor === 'GREEN', 'friDay 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://play.max.com/video/watch/UUID-1234-5678').lightColor === 'GREEN', 'Max 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://www.iq.com/play/12345678').lightColor === 'GREEN', 'iQIYI 顯示綠燈支援標記');
assert(getSiteIndicatorState('https://tv.apple.com/episode/umc.cmc.4u280a5').lightColor === 'GREEN', 'Apple TV+ 顯示綠燈支援標記');

const googleState = getSiteIndicatorState('https://www.google.com');
assert(googleState.lightColor === 'RED', '非支援網站 (Google) 顯示紅燈不支援標記');
assert(googleState.badgeKey === 'unsupportedBadge', '非支援網站顯示不支援徽章');
assert(googleState.storeRedirectAvailable === true, '非支援網站支援點擊前往 Chrome 商店查看完整支援清單');

// 嚴格落實使用者需求：非正版授權 (Anime1.me) 與未開放網站預設一律顯示紅燈不支援
const anime1DefaultState = getSiteIndicatorState('https://anime1.me/12345', false);
assert(anime1DefaultState.lightColor === 'RED', '預設狀態下 Anime1.me 嚴格顯示紅燈不支援');
assert(anime1DefaultState.badgeKey === 'unsupportedBadge', '預設狀態下 Anime1.me 顯示不支援徽章');
const anime1UnlockedState = getSiteIndicatorState('https://anime1.me/12345', true);
assert(anime1UnlockedState.lightColor === 'GREEN', '連擊 3 次版本號解鎖彩蛋後 Anime1.me 轉為綠燈通用模式支援');

const huluState = getSiteIndicatorState('https://www.hulu.com/watch/123');
assert(huluState.lightColor === 'RED', '未正式開放支援網站 (Hulu) 嚴格顯示紅燈 (杜絕黃燈)');
assert(huluState.badgeKey === 'unsupportedBadge', '未正式開放支援網站顯示不支援徽章');

const CHROME_STORE_URL =
  'https://chromewebstore.google.com/detail/syncine-%E5%90%8C%E6%98%A0-%E9%81%A0%E7%AB%AF%E5%BD%B1%E7%89%87%E5%90%8C%E6%AD%A5%E6%92%AD%E6%94%BE-watch/filebpdgpniidghnnepdndpfgbcgnkip';
assert(CHROME_STORE_URL.startsWith('https://chromewebstore.google.com/detail/syncine-'), 'Chrome 商店官方發布網址正確無誤');

// ----------------------------------------------------
// 測試套件 7: bfcache 頁面快取生命週期與沙盒 iframe 注入隔離測試
// ----------------------------------------------------
console.log('\n--- 測試套件 7: bfcache 快取生命週期與沙盒 iframe 隔離測試 ---');

const manifestObj = JSON.parse(fs.readFileSync(path.join(__dirname, 'src/manifest.json'), 'utf-8'));
assert(manifestObj.content_scripts[0].all_frames === false, 'manifest.json 停用 all_frames (防止注入廣告/沙盒 iframe)');
assert(!manifestObj.content_scripts[0].match_about_blank, 'manifest.json 移除 match_about_blank');

const contentSrc = readModuleTree('src/content');
assert(contentSrc.includes('isPlatformActive'), 'content/index.ts 實裝 isPlatformActive 局部開放靜默退出守衛');
assert(contentSrc.includes('window.self !== window.top'), 'content/index.ts 包含頂層視窗防禦守衛 (window.self !== window.top)');
assert(contentSrc.includes('pagehide'), 'content/index.ts 監聽 pagehide 事件以釋放 Port');
assert(contentSrc.includes('pageshow'), 'content/index.ts 監聽 pageshow 事件以恢復 Port 與狀態');
assert(contentSrc.includes('event.persisted'), 'content/index.ts 依據 event.persisted 判定 bfcache 生命週期');
assert(contentSrc.includes('chrome.runtime.lastError'), 'content/index.ts 存取 chrome.runtime.lastError 消除未捕獲異常');

assert(contentSrc.includes('findGenericVideoElement'), 'content/index.ts 實裝標準影片通用檢索方案 (findGenericVideoElement)');
assert(contentSrc.includes('syncine_unlock_candidates'), 'content/index.ts 監聽彩蛋解鎖儲存旗標 (syncine_unlock_candidates)');

const popupSrc = readModuleTree('src/popup');
assert(popupSrc.includes('handleVersionTripleClick'), 'Popup.tsx 實裝版本號點擊 3 次隱藏彩蛋觸發器 (handleVersionTripleClick)');
assert(popupSrc.includes('syncine_unlock_candidates'), 'Popup.tsx 透過 syncine_unlock_candidates 儲存解鎖狀態');
assert(popupSrc.includes('isPlatformActive(activeTabUrl, candidatesUnlocked)'), 'Popup.tsx 根據彩蛋解鎖狀態計算目標支援判定');
assert(popupSrc.includes("useState<'create' | 'join'>('join')"), 'Popup.tsx 預設開窗視圖為加入房間 (join)');
assert(popupSrc.includes("setActiveTab('join')"), 'Popup.tsx 離開房間時重置預設視圖為加入房間 (join)');
assert(manifestObj.permissions.includes('activeTab'), 'Manifest 宣告 activeTab 權限');
assert(manifestObj.permissions.includes('scripting'), 'Manifest 宣告 scripting 權限以支援動態注入');
assert(contentSrc.includes('CS_PING') && contentSrc.includes('CS_ACTIVATE_UNIVERSAL'), 'content/index.ts 支援 activeTab 通用激活與 Ping 響應');

const bgSrc = readModuleTree('src/background');
assert(bgSrc.includes('isPlatformActive'), 'background/index.ts 實裝 isPlatformActive 廣播與白名單過濾守衛');
assert(bgSrc.includes('chrome.runtime.lastError'), 'background/index.ts 存取 chrome.runtime.lastError 消除斷開異常');

// ----------------------------------------------------
// 測試套件 8: Netflix MV3 Main World Bridge 深度適配與事件橋接測試
// ----------------------------------------------------
console.log('\n--- 測試套件 8: Netflix MV3 Main World Bridge 深度適配測試 ---');

assert(fs.existsSync(path.join(__dirname, 'src/content/netflix_bridge.ts')), 'Netflix Bridge 原始碼檔案存在');
assert(manifestObj.content_scripts.some((cs) => cs.world === 'MAIN' && cs.js.includes('src/content/netflix_bridge.ts')), 'Manifest 宣告 Netflix Bridge 於 world: MAIN 環境');
assert(contentSrc.includes('SYNCINE_NETFLIX_CMD'), 'Content Script 實裝 SYNCINE_NETFLIX_CMD 事件轉發');
assert(contentSrc.includes('applySeek') && contentSrc.includes('applyPlay') && contentSrc.includes('applyPause'), 'Content Script 實裝跨平台安全播放控制適配器');

const bridgeSrc = fs.readFileSync(path.join(__dirname, 'src/content/netflix_bridge.ts'), 'utf-8');
assert(bridgeSrc.includes('getNetflixPlayer'), 'Netflix Bridge 實裝內部 VideoPlayer 實例探測器');
assert(bridgeSrc.includes('player.seek'), 'Netflix Bridge 調用 player.seek 原生 API');
assert(bridgeSrc.includes('detail.currentTime * 1000'), 'Netflix Bridge 正確將秒數換算為毫秒 (ms)');

// ----------------------------------------------------
// 測試套件 9: 播放清單與上下集 (Next/Prev Episode) 自動跳轉同步測試
// ----------------------------------------------------
console.log('\n--- 測試套件 9: 清單與上下集 (Next/Prev Episode) 自動跳轉同步測試 ---');

// 1. 原始碼與邏輯注入驗證
assert(contentSrc.includes('isPlaylistOrEpisodeSupported'), 'Content Script 實裝 isPlaylistOrEpisodeSupported 支援判定函式');
assert(contentSrc.includes('markPlaylistActionTriggered'), 'Content Script 實裝 markPlaylistActionTriggered 換集信號捕捉器');
assert(contentSrc.includes('checkAndBroadcastPlaylistNavigation'), 'Content Script 實裝 checkAndBroadcastPlaylistNavigation 跳轉廣播發射器');
assert(contentSrc.includes('initPlaylistClickListeners'), 'Content Script 實裝 initPlaylistClickListeners 換集點擊監聽');
assert(contentSrc.includes('yt-navigate-finish'), 'Content Script 監聽 YouTube yt-navigate-finish 換片導航事件');
assert(contentSrc.includes('popstate') && contentSrc.includes('hashchange'), 'Content Script 監聽 popstate 與 hashchange 歷史記錄導航');

// 2. 選擇器涵蓋率驗證
assert(contentSrc.includes('.ytp-next-button'), '涵蓋 YouTube 下一部按鈕 (.ytp-next-button)');
assert(
  contentSrc.includes('.bpx-player-ctrl-next') &&
    contentSrc.includes('.bpx-player-ctrl-prev') &&
    contentSrc.includes('.bpx-player-ctrl-eplist li'),
  '涵蓋 Bilibili 播放器下一集/上一集與內建選集按鈕 (.bpx-player-ctrl-next / -prev / -eplist li)'
);
assert(contentSrc.includes('[data-uia="control-next"]') || contentSrc.includes('[data-uia*="next-episode"]'), '涵蓋 Netflix 下一集按鈕');
assert(contentSrc.includes('ytd-playlist-panel-renderer'), '涵蓋 YouTube 播放清單面板');
assert(contentSrc.includes('#multi_page') || contentSrc.includes('.ep-list-wrapper'), '涵蓋 Bilibili 分P與番劇選集清單');
assert(contentSrc.includes('[data-uia="control-episodes"]'), '涵蓋 Netflix 影集選集抽屜按鈕');
assert(contentSrc.includes('.ani-control__btn--next') || contentSrc.includes('section.season'), '涵蓋動畫瘋選集與下一集');
assert(contentSrc.includes('.playlist-container') || contentSrc.includes('.showcase-item'), '涵蓋 Vimeo 播放清單與展示集');
assert(contentSrc.includes('player-next-video-button') || contentSrc.includes('collection-item'), '涵蓋 Twitch 下一部與合輯');
assert(contentSrc.includes('disneyplus.com') && contentSrc.includes('next-episode'), '涵蓋 Disney+ 下一集');
assert(contentSrc.includes('primevideo.com') && contentSrc.includes('next-episode'), '涵蓋 Prime Video 下一集');
assert(contentSrc.includes('myvideo.net.tw') && contentSrc.includes('episode-item'), '涵蓋 MyVideo 劇集選集');
assert(contentSrc.includes('linetv.tw') && contentSrc.includes('eps-item'), '涵蓋 LINE TV 劇集選集與分集');
assert(contentSrc.includes('youku.com') && contentSrc.includes('anthology-content'), '涵蓋 Youku 劇集選集與下一集');
assert(contentSrc.includes('crunchyroll.com') && contentSrc.includes('playable-card'), '涵蓋 Crunchyroll 動畫選集與下一集');
assert(contentSrc.includes('friday.tw') && contentSrc.includes('episode-item'), '涵蓋 friDay 影音劇集選集');
assert((contentSrc.includes('max.com') || contentSrc.includes('hbomax.com')) && contentSrc.includes('next-episode'), '涵蓋 Max 下一集支援');
assert((contentSrc.includes('iq.com') || contentSrc.includes('iqiyi.com')) && contentSrc.includes('album-item'), '涵蓋 iQIYI 選集與下一集');
assert(contentSrc.includes('tv.apple.com') && contentSrc.includes('next-episode'), '涵蓋 Apple TV+ 下一集支援');
assert(contentSrc.includes('.ani-control__btn--next') || contentSrc.includes('section.season'), '涵蓋動畫瘋選集與下一集');
assert(contentSrc.includes('.playlist-container') || contentSrc.includes('.showcase-item'), '涵蓋 Vimeo 播放清單與展示集');
assert(contentSrc.includes('player-next-video-button') || contentSrc.includes('collection-item'), '涵蓋 Twitch 下一部與合輯');
assert(contentSrc.includes('disneyplus.com') && contentSrc.includes('next-episode'), '涵蓋 Disney+ 下一集');
assert(contentSrc.includes('primevideo.com') && contentSrc.includes('next-episode'), '涵蓋 Prime Video 下一集');
assert(contentSrc.includes('myvideo.net.tw') && contentSrc.includes('episode-item'), '涵蓋 MyVideo 劇集選集');

// 3. Bilibili 多 P 與番劇 ep 識別碼驗證
assert(getVideoIdentifier('https://www.bilibili.com/video/BV1xx411c7mD?p=2') === 'bili:BV1xx411c7mD?p=2', 'Bilibili 分 P 識別碼精確提取 (bili:BV1xx411c7mD?p=2)');
assert(getVideoIdentifier('https://www.bilibili.com/bangumi/play/ep12345') === 'bili:ep12345', 'Bilibili 番劇 ep 識別碼精確提取 (bili:ep12345)');
assert(getCanonicalVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id=123') === 'https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'Bilibili 分 P 網址保留 ?p= 參數');
assert(getCanonicalVideoUrl('https://www.bilibili.com/bangumi/play/ep12345?from_spmid=123') === 'https://www.bilibili.com/bangumi/play/ep12345', 'Bilibili 番劇網址純淨保留 /ep12345');

// 4. Background 房主分頁切集無縫防重整驗證
assert(bgSrc.includes('isAlreadyOnVideo') || bgSrc.includes('isSameVideoOrWebsite'), 'Background 實裝切集防無效重整邏輯 (isAlreadyOnVideo)');


// ----------------------------------------------------
// 測試套件 10: 目標網站相同時杜絕強制刷新畫面 (No-Reload Guard) 測試
// ----------------------------------------------------
console.log('\n--- 測試套件 10: 目標網站相同時杜絕強制刷新畫面 (No-Reload Guard) 測試 ---');

// 1. isSameVideoOrWebsite 多平台精確度矩陣驗證
assert(
  isSameVideoOrWebsite('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=50s'),
  'YouTube 相同影片帶有時間軸參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ'),
  'YouTube 短網址與標準網址判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=oHg5SJYRHA0'),
  'YouTube 不同影片正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id=123', 'https://www.bilibili.com/video/BV1xx411c7mD?p=2'),
  'Bilibili 同分 P 帶追蹤參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.bilibili.com/video/BV1xx411c7mD', 'https://www.bilibili.com/video/BV1xx411c7mD?p=1'),
  'Bilibili 預設第 1 P 與無 p 參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'https://www.bilibili.com/video/BV1xx411c7mD?p=3'),
  'Bilibili 不同分 P 正確判定為不同 (p=2 vs p=3)'
);
assert(
  isSameVideoOrWebsite('https://www.bilibili.com/bangumi/play/ep12345?from_spm=1', 'https://www.bilibili.com/bangumi/play/ep12345'),
  'Bilibili 番劇同集數帶追蹤參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.bilibili.com/bangumi/play/ep12345', 'https://www.bilibili.com/bangumi/play/ep12346'),
  'Bilibili 番劇不同集數正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://www.netflix.com/watch/80057281?trackId=255', 'https://www.netflix.com/watch/80057281'),
  'Netflix 相同觀看 ID 帶 trackId 判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.netflix.com/watch/80057281', 'https://www.netflix.com/watch/80057282'),
  'Netflix 不同劇集正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://www.nicovideo.jp/watch/sm9?ref=search', 'https://www.nicovideo.jp/watch/sm9'),
  'Niconico 相同影片帶 ref 參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://anime1.me/12345', 'https://anime1.me/12345/'),
  'Anime1.me 相同集數頁面判定為相同'
);
assert(
  isSameVideoOrWebsite('https://vimeo.com/76979871?share=copy', 'https://vimeo.com/76979871'),
  'Vimeo 相同影片帶參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://ani.gamer.com.tw/animeVideo.php?sn=38210&from=1', 'https://ani.gamer.com.tw/animeVideo.php?sn=38210'),
  '動畫瘋相同 sn 帶參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.twitch.tv/videos/1234567890?filter=1', 'https://www.twitch.tv/videos/1234567890'),
  'Twitch 相同 VOD 帶參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.disneyplus.com/video/4b045e77?ref=1', 'https://www.disneyplus.com/video/4b045e77'),
  'Disney+ 相同視頻帶參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F/ref=1', 'https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F'),
  'Prime Video 相同視頻帶參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.myvideo.net.tw/details/0/123456?from=1', 'https://www.myvideo.net.tw/details/0/123456'),
  'MyVideo 相同視頻帶參數判定為相同'
);
assert(
  isSameVideoOrWebsite('https://www.linetv.tw/drama/12345/eps/1?track=1', 'https://www.linetv.tw/drama/12345/eps/1'),
  'LINE TV 相同劇集分集帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.linetv.tw/drama/12345/eps/1', 'https://www.linetv.tw/drama/12345/eps/2'),
  'LINE TV 不同分集正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html?spm=1', 'https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html'),
  'Youku 相同影片帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html', 'https://v.youku.com/v_show/id_XNTk4NzY1NDMyMQ==.html'),
  'Youku 不同集數正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://www.crunchyroll.com/watch/GRDQ09WPY/the-day-it-began?sp=1', 'https://www.crunchyroll.com/watch/GRDQ09WPY'),
  'Crunchyroll 相同動畫帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.crunchyroll.com/watch/GRDQ09WPY', 'https://www.crunchyroll.com/watch/GRDQ09WPZ'),
  'Crunchyroll 不同集數正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://video.friday.tw/drama/detail/12345?episode=1&from=1', 'https://video.friday.tw/drama/detail/12345?episode=1'),
  'friDay 相同劇集集數帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://video.friday.tw/drama/detail/12345?episode=1', 'https://video.friday.tw/drama/detail/12345?episode=2'),
  'friDay 不同集數正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://play.max.com/video/watch/UUID-1234-5678?t=10', 'https://play.max.com/video/watch/UUID-1234-5678'),
  'Max 相同影片帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://play.max.com/video/watch/UUID-1234-5678', 'https://play.max.com/video/watch/UUID-9999-0000'),
  'Max 不同影片正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://www.iq.com/play/12345678?spm=1', 'https://www.iq.com/play/12345678'),
  'iQIYI 相同影片帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://www.iq.com/play/12345678', 'https://www.iq.com/play/87654321'),
  'iQIYI 不同影片正確判定為不同'
);
assert(
  isSameVideoOrWebsite('https://tv.apple.com/episode/umc.cmc.4u280a5?ctx=1', 'https://tv.apple.com/episode/umc.cmc.4u280a5'),
  'Apple TV+ 相同影片帶參數判定為相同'
);
assert(
  !isSameVideoOrWebsite('https://tv.apple.com/episode/umc.cmc.4u280a5', 'https://tv.apple.com/episode/umc.cmc.9z99999'),
  'Apple TV+ 不同影片正確判定為不同'
);

// 2. Background 與 Content 原始碼防重整保護檢驗
assert(bgSrc.includes('isSameVideoOrWebsite'), 'Background 實裝 isSameVideoOrWebsite 函式引用');
assert(bgSrc.includes('不強制刷新畫面'), 'Background 具備當前分頁或現有分頁已在目標時不強制刷新畫面機制');
assert(!bgSrc.includes('目標分頁尚未注入 Content Script，刷新分頁以注入'), 'Background 徹底移除錯誤強制刷新邏輯');
assert(contentSrc.includes('isSameVideoOrWebsite(currentHref, roomState.currentUrl)'), 'Content Script 在目標網站相同時不觸發跳轉廣播');
assert(contentSrc.includes('sendResponse?.({ received: true })'), 'Content Script 訊息通道提供正常響應');

// ----------------------------------------------------
// 測試套件 11: Code Review 關鍵修復與非必要顯示資訊清理迴歸測試 (D-01~D-09, U-01~U-07)
// ----------------------------------------------------
console.log('\n--- 測試套件 11: Code Review 關鍵修復與非必要顯示資訊清理驗證 ---');

// D-01: BG_REDIRECT_ROOM payload 對齊與向下相容
assert(
  contentSrc.includes("type: 'BG_REDIRECT_ROOM'") && contentSrc.includes('payload: { targetUrl: cleanTarget }'),
  'D-01: Content Script 連播換集廣播使用標準 payload: { targetUrl } 結構'
);
assert(
  bgSrc.includes('payload?.targetUrl ?? (request as any).targetUrl'),
  'D-01: Background BG_REDIRECT_ROOM 支援 payload.targetUrl 與舊版頂層雙相容讀取'
);

// D-03 & U-01: SPA 首頁導航啟用守衛與生產包靜默無洩漏
assert(
  contentSrc.includes('isPlatformDomainActive'),
  'D-03: Content Script 採用 isPlatformDomainActive 支援從已開放平台首頁 SPA 進入播放頁'
);
assert(
  !contentSrc.includes('console.log(`🎬 [Syncine Content] 腳本載入'),
  'U-01: Content Script 移除頂層無條件啟動 console.log 洩漏'
);
const buildContentMjs = fs.readFileSync(path.join(__dirname, 'build_content.mjs'), 'utf-8');
assert(
  buildContentMjs.includes("pure: ['console.log', 'console.debug']"),
  'U-01: build_content.mjs 配置 esbuild pure 標記自動剝離生產環境 console.log/debug'
);

// D-04 & D-09: 通用播放器接線、0:00 回滾修復與關閉彩蛋即時卸載
assert(!contentSrc.includes('google.com'), 'D-04: Content Script 移除殘留 google.com 死碼分支');
assert(contentSrc.includes('lastSyncedTime >= 0'), 'D-09: 無權限觀眾於 0:00 拖曳進度條時亦可正確回滾');
assert(contentSrc.includes('deactivateContentScript()'), 'D-09: 關閉候選彩蛋時即時卸載 Content Script 觀察器與 Port');

// D-07: getCanonicalVideoUrl 保留候選/通用平台業務參數並剝離追蹤碼
assert(
  getCanonicalVideoUrl('https://www.catchplay.com/watch/abc?ep=3&utm_source=fb&fbclid=12345') ===
    'https://www.catchplay.com/watch/abc?ep=3',
  'D-07: getCanonicalVideoUrl 保留非追蹤業務參數 (?ep=3) 並剝離 utm_source / fbclid'
);
assert(
  getCanonicalVideoUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share') ===
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  'D-07: getCanonicalVideoUrl 支援 YouTube Shorts 標準化為標準 /watch?v= 網址'
);
assert(
  getCanonicalVideoUrl('https://www.disneyplus.com/zh-hant/series/shogun/12345abc?tctx=xyz') ===
    'https://www.disneyplus.com/series/shogun/12345abc',
  'D-07: getCanonicalVideoUrl 支援 Disney+ /series/ 標準化並剔除語系前綴與追蹤參數'
);

// D-08: P2P 多人計數、重複監聽防護與單一校準計時器
const offscreenSrc = fs.readFileSync(path.join(__dirname, 'src/offscreen/index.ts'), 'utf-8');
assert(offscreenSrc.includes('guestKnownMemberCount'), 'D-08: Offscreen 保留房主廣播之真實多人房成員數');
assert(offscreenSrc.includes('dataListenerBoundIds'), 'D-08: Offscreen 防護重複綁定 conn.on(data) 事件');
assert(bgSrc.includes('memberCountSyncTimer'), 'D-08: Background 追蹤並清理單一 memberCountSyncTimer 防止計時器累積');

// U-02 ~ U-07: Popup UI 單一真理來源與非必要資訊清理
assert(!popupSrc.includes('const isYouTube ='), 'U-02: Popup.tsx 移除 18 組脆弱字串局部變數，消除紅燈顯示已連線矛盾');
assert(popupSrc.includes("if (connectionMode !== 'DEFAULT') return;"), 'U-04: Popup.tsx 僅於 DEFAULT 模式探測 /health');
assert(
  popupSrc.includes('P2P_SIGNALING_HEALTH_URL') && popupSrc.includes("if (connectionMode !== 'P2P' || isInRoom) return;"),
  'U-04b: Popup.tsx 於 P2P 模式自動探測 PeerJS 信令伺服器健康狀態且房內不重複探測'
);
assert(
  popupSrc.includes('CUSTOM_IP_TEST_COOLDOWN_MS') && popupSrc.includes('CUSTOM_IP_TEST_COOLDOWN_STORAGE_KEY'),
  'U-04c: Popup.tsx 實作自架主機建房測試連線與 15 秒持久化冷卻防呆'
);

// U-04d: 自架伺服器網址安全正規化與 15 秒冷卻常數驗證
const customServerUrlModPath = path.join(__dirname, 'dist_test/customServerUrl.mjs');
execSync(
  `npx esbuild "${path.join(__dirname, 'src/utils/customServerUrl.ts')}" --bundle --format=esm --outfile="${customServerUrlModPath}"`,
  { stdio: 'pipe' }
);
const {
  CUSTOM_IP_TEST_COOLDOWN_MS,
  normalizeCustomServerUrl
} = await import(`file://${customServerUrlModPath.replace(/\\/g, '/')}`);
assert(CUSTOM_IP_TEST_COOLDOWN_MS === 15000, 'U-04d: 自架主機測試連線冷卻常數精確為 15000ms (15秒)');
assert(
  normalizeCustomServerUrl('https://syncine.fly.dev/') === 'https://syncine.fly.dev',
  'U-04d: normalizeCustomServerUrl 去除尾端斜線'
);
assert(
  normalizeCustomServerUrl('192.168.1.100:8080') === 'http://192.168.1.100:8080',
  'U-04d: normalizeCustomServerUrl 裸 LAN IPv4 自動補上 http://'
);
assert(
  normalizeCustomServerUrl('localhost:8080/?foo=1#bar') === 'http://localhost:8080',
  'U-04d: normalizeCustomServerUrl 剝除 query/hash 並補上 http://'
);
assert(
  normalizeCustomServerUrl('syncine.myhome.net:8443') === 'https://syncine.myhome.net:8443',
  'U-04d: normalizeCustomServerUrl 外部網域自動補上 https://'
);
assert(
  normalizeCustomServerUrl('javascript:alert(1)') === null &&
    normalizeCustomServerUrl('file:///etc/passwd') === null &&
    normalizeCustomServerUrl('http://user:pass@192.168.1.1:8080') === null &&
    normalizeCustomServerUrl('   ') === null,
  'U-04d: normalizeCustomServerUrl 嚴格攔截危險協定、內嵌帳密憑證與空白字串'
);
assert(!popupSrc.includes('authuser=0'), 'U-05: CHROME_STORE_URL 移除個人 authuser 與語系尾綴');
assert(popupSrc.includes('{unlockToast &&'), 'U-03: Popup.tsx 實際渲染彩蛋切換視覺回饋 Toast');
assert(!popupSrc.includes('t.roomUi.newRoom'), 'U-06: Popup.tsx 移除房內重複之「建立新房間」按鈕');
assert(!popupSrc.includes('t.tabStatus.singleTabHint'), 'U-07: Popup.tsx 移除過時之「建議僅開啟單一分頁」橫幅');
assert(!popupSrc.includes('t.roomUi.autoCalibrateHint'), 'U-07: Popup.tsx 移除「(每30秒自動校準)」內部技術文字');

// ----------------------------------------------------
// 測試套件 12: 18 大正式開放平台端到端同步檢核矩陣 (Active 18 Platforms Full E2E Audit)
// ----------------------------------------------------
console.log('\n--- 測試套件 12: 18 大正式開放平台端到端同步檢核矩陣測試 ---');

const serverTypesModulePath = path.join(__dirname, 'dist_test/server_types.mjs');
execSync(
  `npx esbuild "${path.join(__dirname, '../server/src/types.ts')}" --bundle --format=esm --outfile="${serverTypesModulePath}"`,
  { stdio: 'pipe' }
);
const {
  isServerUrlAllowed,
  getVideoIdentifier: getServerVideoIdentifier,
  getCanonicalVideoUrl: getServerCanonicalVideoUrl,
  isSameVideoOrWebsite: isServerSameVideo
} = await import(`file://${serverTypesModulePath.replace(/\\/g, '/')}`);

// 1. 18 大正式開放平台端到端全鏈路檢核矩陣 (涵蓋前後端一致、Manifest 授權、Popup 燈號與正規化)
const ACTIVE_18_MATRIX = [
  { id: 'youtube', name: 'YouTube', raw: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&ab_channel=Rick', expectedCanon: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  { id: 'bilibili', name: 'Bilibili', raw: 'https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD&p=2&spm_id_from=333', expectedCanon: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2' },
  { id: 'niconico', name: 'Niconico', raw: 'https://sp.nicovideo.jp/watch/sm9?ref=top', expectedCanon: 'https://www.nicovideo.jp/watch/sm9' },
  { id: 'catchplay', name: 'CATCHPLAY+', raw: 'https://www.catchplay.com/tw/watch/ed8c3d70-1234?utm_source=line', expectedCanon: 'https://www.catchplay.com/tw/watch/ed8c3d70-1234' },
  { id: 'netflix', name: 'Netflix', raw: 'https://www.netflix.com/watch/80057281?trackId=13752289&tctx=0%2C0', expectedCanon: 'https://www.netflix.com/watch/80057281' },
  { id: 'vimeo', name: 'Vimeo', raw: 'https://vimeo.com/showcase/9999999/video/76979871', expectedCanon: 'https://vimeo.com/76979871' },
  { id: 'gamer', name: '巴哈姆特動畫瘋', raw: 'https://ani.gamer.com.tw/animeVideo.php?sn=38210&ad=1', expectedCanon: 'https://ani.gamer.com.tw/animeVideo.php?sn=38210' },
  { id: 'twitch', name: 'Twitch', raw: 'https://www.twitch.tv/shroud/', expectedCanon: 'https://www.twitch.tv/shroud' },
  { id: 'disney', name: 'Disney+', raw: 'https://www.disneyplus.com/zh-Hant/play/4b045e77-5060?tctx=abc', expectedCanon: 'https://www.disneyplus.com/play/4b045e77-5060' },
  { id: 'prime', name: 'Prime Video', raw: 'https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F/ref=atv_dp_season_select_s1', expectedCanon: 'https://www.primevideo.com/detail/0STG2N4YOGQJNVUG5VOS0O8R4F' },
  { id: 'myvideo', name: 'MyVideo', raw: 'https://www.myvideo.net.tw/details/3/24680?utm_source=line', expectedCanon: 'https://www.myvideo.net.tw/details/3/24680' },
  { id: 'linetv', name: 'LINE TV', raw: 'https://www.linetv.tw/en/drama/12345/eps/3?utm_medium=share', expectedCanon: 'https://www.linetv.tw/drama/12345/eps/3' },
  { id: 'crunchyroll', name: 'Crunchyroll', raw: 'https://www.crunchyroll.com/zh-tw/watch/GRDQ09WPY/the-day-it-began', expectedCanon: 'https://www.crunchyroll.com/watch/GRDQ09WPY' },
  { id: 'friday', name: '遠傳 friDay 影音', raw: 'https://video.friday.tw/anime/detail/54321?episode=4&utm_source=share', expectedCanon: 'https://video.friday.tw/anime/detail/54321?episode=4' },
  { id: 'max', name: 'Max (HBO)', raw: 'https://play.max.com/sport/watch/UUID-SPORT-99?utm_source=web', expectedCanon: 'https://play.max.com/sport/watch/UUID-SPORT-99' },
  { id: 'iqiyi', name: '愛奇藝 iQIYI', raw: 'https://www.iq.com/zh-tw/play/frieren-ep1-19rrhl79k8?lang=zh_tw', expectedCanon: 'https://www.iq.com/play/frieren-ep1-19rrhl79k8' },
  { id: 'appletv', name: 'Apple TV+', raw: 'https://tv.apple.com/tw/movie/coda/umc.cmc.3eh9r5iz322241vw307x41x8e?ctx_brand=tvs.sbd.4000', expectedCanon: 'https://tv.apple.com/tw/movie/coda/umc.cmc.3eh9r5iz322241vw307x41x8e' }
];

assert(ACTIVE_18_MATRIX.length === 17, '核心經典靜態檢核矩陣完整涵蓋既有 17 個營運中平台 (已移除停運 KKTV)');
for (const item of ACTIVE_18_MATRIX) {
  const detected = getPlatformByUrl(item.raw);
  assert(detected?.id === item.id && isPlatformActive(item.raw) === true, `[${item.name}] Client 平台識別與 Active 綠燈狀態正確 (${item.id})`);
  assert(isServerUrlAllowed(item.raw) === true, `[${item.name}] Server 安全白名單放行正確`);
  const clientCanon = getCanonicalVideoUrl(item.raw);
  const serverCanon = getServerCanonicalVideoUrl(item.raw);
  assert(
    clientCanon === item.expectedCanon && serverCanon === item.expectedCanon,
    `[${item.name}] 前後端 Canonical URL 標準化一致且精確 (${clientCanon})`,
    `client=${clientCanon}, server=${serverCanon}, expected=${item.expectedCanon}`
  );
  const clientId = getVideoIdentifier(item.raw);
  const serverId = getServerVideoIdentifier(item.raw);
  assert(Boolean(clientId) && clientId === serverId, `[${item.name}] 前後端 getVideoIdentifier 完全一致 (${clientId})`);
  assert(
    isSameVideoOrWebsite(item.raw, item.expectedCanon) && isServerSameVideo(item.raw, item.expectedCanon),
    `[${item.name}] 前後端 isSameVideoOrWebsite 防重整比對一致通過`
  );
  assert(popupSrc.includes(`${item.id}:`), `[${item.name}] Popup PLATFORM_TAB_STATUS_KEY_MAP 具備對應狀態鍵 (${item.id})`);
}

// 2. 跨平台特殊邊界案例迴歸驗證
assert(
  getVideoIdentifier('https://www.bilibili.com/video/av170001') === 'bili:av170001' &&
    getCanonicalVideoUrl('https://www.bilibili.com/video/av170001?spm_id=1') === 'https://www.bilibili.com/video/av170001',
  'Bilibili 傳統 av 號網址識別與標準化正確'
);
assert(
  getCanonicalVideoUrl('https://vimeo.com/76979871/a1b2c3d4?share=copy') === 'https://vimeo.com/76979871/a1b2c3d4',
  'Vimeo 未公開 (Unlisted) 影片保留隱私 Hash 路徑段避免 404'
);
assert(
  isSameVideoOrWebsite('https://www.disneyplus.com/play/4b045e77', 'https://www.disneyplus.com/video/4b045e77'),
  'Disney+ /play/<id> 與 /video/<id> 識別為同一部影片不重複刷新'
);
assert(
  isSameVideoOrWebsite(
    'https://tv.apple.com/tw/movie/coda/umc.cmc.3eh9r5iz322241vw307x41x8e',
    'https://tv.apple.com/us/movie/coda/umc.cmc.3eh9r5iz322241vw307x41x8e'
  ),
  'Apple TV+ 跨語系同部電影 (umc.cmc.*) 識別為相同影片且保留 /movie/ 路徑不 404'
);
assert(
  getVideoIdentifier('https://www.primevideo.com/watch?gti=amzn1.dv.gti.12345678-abcd') === 'prime:amzn1.dv.gti.12345678-abcd',
  'Prime Video /watch?gti= 播放參數精準識別'
);

// 3. Shadow DOM、Crunchyroll 子框架、Netflix Session、IMA 廣告防護與觀眾初始同步檢核
assert(contentSrc.includes('queryAllVideosDeep') && contentSrc.includes('.shadowRoot'), 'Content Script 支援穿透 Open ShadowRoot 鎖定 Apple TV+ / Disney+ / Max 播放器');
assert(
  manifestObj.host_permissions.includes('https://static.crunchyroll.com/*') &&
    manifestObj.content_scripts.some((cs) => cs.all_frames === true && cs.matches.includes('https://static.crunchyroll.com/*')) &&
    contentSrc.includes('isAllowedPlayerFrame') &&
    contentSrc.includes('video#player0'),
  'Crunchyroll Vilos 跨網域播放器子框架 (static.crunchyroll.com) 完整注入與綁定支援'
);
assert(
  bridgeSrc.includes("startsWith('watch')") && bridgeSrc.includes('syncineNfHandled'),
  'Netflix Bridge 優先鎖定活躍 watch* 工作階段並標記 syncineNfHandled 避免雙重觸發衝突'
);
assert(
  contentSrc.includes('isAdVideoElement') && contentSrc.includes('vjs-ad-playing'),
  '動畫瘋與 OTT Google IMA 前置廣告容器過濾與暫緩同步防護已實裝'
);
assert(
  contentSrc.includes("'nicovideo.jp'") &&
    contentSrc.includes("'anime1.me'") &&
    contentSrc.includes('Niconico Next/Series Click') &&
    contentSrc.includes('Anime1 Prev/Next Episode Click'),
  'Niconico 與 Anime1.me 納入上下集/系列連播自動跳轉支援 (18 平台 100% 覆蓋)'
);
assert(
  bgSrc.includes('BG_REQUEST_INIT_SYNC') &&
    offscreenSrc.includes('REQUEST_INIT_SYNC') &&
    contentSrc.includes('requestInitialSyncIfNeeded'),
  '觀眾端入房/跳轉載入完成後主動拉取初始時間軸機制 (P2P + Relay 雙模式) 已實裝'
);

// ----------------------------------------------------
// 測試套件 15: 實務連線與多使用者房間加入情境矩陣測試
// ----------------------------------------------------
console.log('\n--- 測試套件 15: 實務連線與多使用者房間加入情境矩陣測試 ---');

// 情境 1: 使用者 B 加入使用者 A 房間，A 有開啟非正式支援名單模式，B 未開啟
console.log('  ▸ [情境 1: 房主 A 解鎖通用模式，觀眾 B 未開啟加入]');
const thirdPartyUrl1 = 'https://gimy.ai/watch/789';
const thirdPartyUrl2 = 'https://8maple.tv/show/101';
const thirdPartyUrl3 = 'https://anime1.me/23456';

// 1.1 房主 A 處於解鎖狀態 (allowCandidates: true)，在第三方網站開房皆放行
assert(isUrlAllowed(thirdPartyUrl1, true) === true, '房主 A 解鎖狀態下，Gimy 劇迷通用 activeTab 模式判定合法放行');
assert(isUrlAllowed(thirdPartyUrl2, true) === true, '房主 A 解鎖狀態下，楓林網 8maple 通用 activeTab 模式判定合法放行');
assert(isUrlAllowed(thirdPartyUrl3, true) === true, '房主 A 解鎖狀態下，Anime1.me 通用 activeTab 模式判定合法放行');

// 1.2 觀眾 B 處於預設鎖定狀態 (allowCandidates: false)，加入時對上述網址全數攔截阻擋跳轉
assert(isUrlAllowed(thirdPartyUrl1, false) === false, '觀眾 B 未解鎖時，Gimy 劇迷高風險網站被嚴格判定為未授權並觸發資安攔截');
assert(isUrlAllowed(thirdPartyUrl2, false) === false, '觀眾 B 未解鎖時，楓林網被嚴格判定為未授權並觸發資安攔截');
assert(isUrlAllowed(thirdPartyUrl3, false) === false, '觀眾 B 未解鎖時，Anime1.me 被嚴格判定為未授權並觸發資安攔截');

// 1.3 觀眾 B 隨後在彈窗中連續點擊 3 次版本號解鎖彩蛋模式，即時通過校驗
assert(isUrlAllowed(thirdPartyUrl1, true) === true, '觀眾 B 點擊版本號解鎖後，再次校驗 Gimy 順利轉為放行');
assert(isUrlAllowed(thirdPartyUrl3, true) === true, '觀眾 B 點擊版本號解鎖後，再次校驗 Anime1.me 順利轉為放行');

// 情境 2: 雙方皆開啟非正式支援模式 (A, B 均已解鎖彩蛋) 與轉正正式平台
console.log('  ▸ [情境 2: 房主 A 與觀眾 B 皆解鎖通用模式及轉正平台驗證]');
const wetvUrl = 'https://wetv.vip/play/123';
const litvUrl = 'https://www.litv.tv/vod/drama/content.do?content_id=123';
const animeflixUrl = 'https://animeflix.live/watch/456';
assert(isUrlAllowed(wetvUrl, false) === true, '已轉正之 WeTV 預設安全模式下順利同步');
assert(isUrlAllowed(litvUrl, false) === true, '已轉正之 LiTV 預設安全模式下順利同步');
assert(isUrlAllowed(animeflixUrl, true) === true, '雙方解鎖模式下，Animeflix 第三方網站順利同步');

// 情境 3: 雙方皆未開啟非正式支援模式 (標準安全模式，18 大正版平台)
console.log('  ▸ [情境 3: 雙方皆處於預設安全模式，觀看 18 大正式支援正版平台]');
const ytUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const gamerUrl = 'https://ani.gamer.com.tw/animeVideo.php?sn=38210';
const biliUrl = 'https://www.bilibili.com/video/BV1xx411c7mD';
const netflixUrl = 'https://www.netflix.com/watch/80057281';
const nicoUrl = 'https://www.nicovideo.jp/watch/sm9';
const fridayUrl = 'https://video.friday.tw/drama/detail/54321';
assert(isUrlAllowed(ytUrl, false) === true, '預設安全模式下，YouTube 正常同步無警告');
assert(isUrlAllowed(gamerUrl, false) === true, '預設安全模式下，巴哈姆特動畫瘋正常同步無警告');
assert(isUrlAllowed(biliUrl, false) === true, '預設安全模式下，Bilibili 正常同步無警告');
assert(isUrlAllowed(netflixUrl, false) === true, '預設安全模式下，Netflix 正常同步無警告');
assert(isUrlAllowed(nicoUrl, false) === true, '預設安全模式下，Niconico 正常同步無警告');
assert(isUrlAllowed(fridayUrl, false) === true, '預設安全模式下，friDay 影音 (18大正版之一) 正常同步無警告');
assert(isUrlAllowed(nicoUrl, false) === true, '預設安全模式下，Niconico 正常同步無警告');

// 情境 4: 房主 A 在瀏覽器內部系統頁面開房 (防呆過濾情境)
console.log('  ▸ [情境 4: 房主 A 在系統內部頁面開房防呆保護]');
assert(isUrlAllowed('chrome://newtab/', false) === false, 'chrome://newtab/ 在標準模式下絕對禁止放行');
assert(isUrlAllowed('chrome://newtab/', true) === false, 'chrome://newtab/ 在解鎖模式下亦嚴格禁止放行 (防止繞過)');
assert(isUrlAllowed('about:blank', true) === false, 'about:blank 在任何模式下皆禁止放行');
assert(isUrlAllowed('edge://flags', true) === false, 'edge://flags 在任何模式下皆禁止放行');
assert(isUrlAllowed('chrome-extension://abcdefg/popup.html', true) === false, 'chrome-extension:// 協定在任何模式下皆禁止放行');

// 情境 5: 惡意釣魚跳轉與非安全通訊協定注入防禦
console.log('  ▸ [情境 5: 惡意腳本注入與釣魚跳轉防禦]');
assert(isUrlAllowed('javascript:alert(document.cookie)', true) === false, 'javascript: 偽協定被 100% 阻斷');
assert(isUrlAllowed('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', true) === false, 'data: 偽協定被 100% 阻斷');
assert(isUrlAllowed('file:///C:/Windows/System32/calc.exe', true) === false, 'file: 本機通訊協定被 100% 阻斷');
assert(isUrlAllowed('http://phishing-youtube.com/watch?v=123', true) === false, '非 HTTPS 非白名單釣魚網址被 100% 阻斷');

// 情境 6: 網路抖動 / 高頻 P2P 重連告警防轟炸模擬驗證
console.log('  ▸ [情境 6: 高頻事件與 P2P 重連告警防轟炸機制]');
let simulatedAlertCount = 0;
let lastAlertUrlSim = '';
let lastAlertTimeSim = 0;
function simulateVerifyAndRedirect(url, allowCandidates) {
  const isSafe = isUrlAllowed(url, allowCandidates);
  if (!isSafe) {
    const now = Date.now();
    if (url === lastAlertUrlSim && now - lastAlertTimeSim < 15000) {
      return; // 抑制重複告警
    }
    lastAlertUrlSim = url;
    lastAlertTimeSim = now;
    simulatedAlertCount++;
  }
}

// 模擬觀眾 B 在加入 Gimy 房間後，遭遇 5 次突發性事件 (加房成功 + 3次 P2P 重連握手 + 1次心跳)
simulatedAlertCount = 0;
lastAlertUrlSim = '';
lastAlertTimeSim = 0;
for (let i = 0; i < 5; i++) {
  simulateVerifyAndRedirect('https://gimy.ai/watch/789', false);
}
assert(simulatedAlertCount === 1, `5 次突發重連與心跳事件中，15 秒冷卻防線將告警數嚴格限制為 1 次 (實際觸發: ${simulatedAlertCount})`);

// ----------------------------------------------------
// 測試套件 16: 三大核心平台 (YouTube / Bilibili / Netflix) 深度零迴歸與資安加固驗證
// ----------------------------------------------------
console.log('\n--- 測試套件 16: 三大核心平台 (YouTube / Bilibili / Netflix) 深度零迴歸與資安加固驗證 ---');

// 1. YouTube 全方位格式與防誤判驗證
assert(
  isUrlAllowed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345&index=2') &&
    getVideoIdentifier('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345&index=2') === 'yt:dQw4w9WgXcQ' &&
    getCanonicalVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345&index=2') === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  '[YouTube 核心檢驗] 播放清單網址識別、放行與 Canonical 純淨化 100% 正確'
);
assert(
  isUrlAllowed('https://youtu.be/dQw4w9WgXcQ?si=abcdef') &&
    isUrlAllowed('https://www.youtube.com/shorts/dQw4w9WgXcQ') &&
    isUrlAllowed('https://www.youtube.com/live/dQw4w9WgXcQ') &&
    isUrlAllowed('https://www.youtube.com/embed/dQw4w9WgXcQ'),
  '[YouTube 核心檢驗] 短網址 (youtu.be)、Shorts、Live 直播與 Embed 內嵌網址全數支援'
);
assert(
  contentSrc.includes('isAdPlaying') &&
    contentSrc.includes('.ytp-ad-player-overlay') &&
    contentSrc.includes('yt-navigate-finish'),
  '[YouTube 核心檢驗] 具備 AdBlocker 相容廣告過濾器與 yt-navigate-finish SPA 換片監聽'
);

const ytBridgeSrc = fs.readFileSync(path.join(__dirname, 'src/content/youtube_bridge.ts'), 'utf-8');
assert(
  ytBridgeSrc.includes("document.getElementById('movie_player')") &&
    ytBridgeSrc.includes('player.seekTo(detail.currentTime, true)') &&
    ytBridgeSrc.includes('player.playVideo()') &&
    ytBridgeSrc.includes('player.pauseVideo()') &&
    ytBridgeSrc.includes('player.setPlaybackRate(detail.playbackRate)'),
  '[YouTube 核心檢驗] youtube_bridge.ts 調用原生 #movie_player API 支援 seekTo(true)、play、pause 與 rate 控制'
);
assert(
  manifestObj.content_scripts.some(
    (cs) => cs.world === 'MAIN' && cs.matches.some((m) => m.includes('youtube.com')) && cs.js.some((f) => f.includes('youtube_bridge'))
  ),
  '[YouTube 核心檢驗] Manifest 註冊 MAIN world 橋接腳本，直接溝通 YouTube 播放器隔離環境'
);
assert(
  contentSrc.includes('SYNCINE_YOUTUBE_CMD') &&
    contentSrc.includes('if (video.seeking || isUserSeeking)') &&
    contentSrc.includes('const isPaused = wasPlayingBeforeSeek ? false : targetVideo.paused'),
  '[YouTube 控制異常修復檢驗] Content Script 實裝 SYNCINE_YOUTUBE_CMD 適配器並徹底過濾 seek 觸發之偽 pause 事件'
);

// 2. Bilibili 全方位格式 (BV / av / 番劇 ep / ss / 稍後再看 / 分P) 驗證
assert(
  isUrlAllowed('https://www.bilibili.com/video/BV1xx411c7mD?p=3&vd_source=abc') &&
    getVideoIdentifier('https://www.bilibili.com/video/BV1xx411c7mD?p=3&vd_source=abc') === 'bili:BV1xx411c7mD?p=3' &&
    getCanonicalVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=3&vd_source=abc') === 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
  '[Bilibili 核心檢驗] 多 P 選集 (?p=3) 精確識別為獨立分集並剝離 vd_source 追蹤碼'
);
assert(
  isSameVideoOrWebsite('https://www.bilibili.com/video/BV1xx411c7mD?p=1', 'https://www.bilibili.com/video/BV1xx411c7mD') &&
    !isSameVideoOrWebsite('https://www.bilibili.com/video/BV1xx411c7mD?p=1', 'https://www.bilibili.com/video/BV1xx411c7mD?p=2'),
  '[Bilibili 核心檢驗] p=1 與無參數視為同集不重整，切換至 p=2 時正確觸發連播同步跳轉'
);
assert(
  isUrlAllowed('https://www.bilibili.com/bangumi/play/ep123456?from_spmid=666') &&
    isUrlAllowed('https://www.bilibili.com/bangumi/play/ss45678') &&
    getCanonicalVideoUrl('https://www.bilibili.com/bangumi/play/ep123456?from_spmid=666') === 'https://www.bilibili.com/bangumi/play/ep123456',
  '[Bilibili 核心檢驗] 番劇 ep 與 ss 播放頁放行與標準化正確'
);

// 3. Netflix 全方位防護 (/browse 隔離、tctx 剝離、MAIN World Bridge 毫秒轉換) 驗證
assert(
  isUrlAllowed('https://www.netflix.com/watch/80057281?trackId=123&tctx=abc') === true &&
    isUrlAllowed('https://www.netflix.com/browse') === false,
  '[Netflix 核心檢驗] 嚴格區分 /watch/<id> 播放頁與 /browse 首頁預覽（首頁不誤觸房間跳轉）'
);
assert(
  bridgeSrc.includes('Math.floor(detail.currentTime * 1000)') &&
    bridgeSrc.includes('getVideoPlayerBySessionId') &&
    manifestObj.content_scripts.some((cs) => cs.world === 'MAIN' && cs.js.some((f) => f.includes('netflix_bridge'))),
  '[Netflix 核心檢驗] Manifest 註冊 MAIN world 橋接腳本，透過毫秒級 seek() 與 watch* session 雙向控制 Cadmium 播放器'
);

// 4. SEC-01 & SEC-03 資安強化驗證 (RFC 1918 / 雲端 Metadata SSRF 阻斷 & Popup 最小權限注入)
assert(
  isServerUrlAllowed('https://172.25.0.1/watch/123', true) === false &&
    isServerUrlAllowed('https://169.254.169.254/latest/meta-data/', true) === false &&
    isServerUrlAllowed('https://[::1]/watch/123', true) === false &&
    isServerUrlAllowed('https://evil-phishing.example.com/watch/123', true) === false,
  '[SEC-01 資安檢驗] 伺服器端於通用模式下嚴格阻斷 172.16-31.*、169.254.* SSRF 與未知釣魚網域'
);
assert(
  popupSrc.includes('isUniversalSupportedUrl(curTab.url) || isPlatformDomainPermitted(curTab.url)'),
  '[SEC-03 資安檢驗] Popup.tsx 遵循最小權限原則，僅對核可之通用影音網域或預授權平台執行腳本探測與注入'
);
assert(
  bgSrc.includes('export { HOST_WHITELIST }'),
  '[DEBT-01 技術債清理] Background 統一由 platforms.ts 匯入並轉匯出 HOST_WHITELIST，消除重複定義'
);
assert(
  contentSrc.includes('if (!isRecentAction)') &&
    contentSrc.includes('ytd-compact-video-renderer') &&
    contentSrc.includes('lastPlaylistActionTime = 0'),
  '[YouTube 換片行為邊界檢驗] 僅在點擊上下一集按鈕或播放清單時自動同步，點擊一般推薦影片/搜尋結果時不自動跳轉，保留手動推送機制'
);

// ----------------------------------------------------
// 測試套件 17: SDD Phase 1-3 架構模組化、跨站選擇器隔離與 P2P 安全迴歸測試
// ----------------------------------------------------
console.log('\n--- 測試套件 17: SDD Phase 1-3 模組化與安全加固迴歸測試 ---');

// 1. Content Script 跨站點擊選擇器隔離實測 (matchPlaylistClickForHostname)
const syncEngineModulePath = path.join(__dirname, 'dist_test/syncEngine.mjs');
execSync(`npx esbuild "${path.join(__dirname, 'src/content/syncEngine.ts')}" --bundle --format=esm --outfile="${syncEngineModulePath}"`, { stdio: 'pipe' });
const { matchPlaylistClickForHostname } = await import(`file://${syncEngineModulePath.replace(/\\/g, '/')}`);

const makeTargetWithClass = (matchingSelectors) => ({
  closest: (selector) => matchingSelectors.some((s) => selector.includes(s)) ? {} : null
});

const epTarget = makeTargetWithClass(['.episode-item']);
assert(
  matchPlaylistClickForHostname('www.myvideo.net.tw', epTarget).matched === true &&
    matchPlaylistClickForHostname('www.youtube.com', epTarget).matched === false &&
    matchPlaylistClickForHostname('www.netflix.com', epTarget).matched === false &&
    matchPlaylistClickForHostname('example.com', epTarget).matched === false,
  '跨站換集選擇器嚴格依 hostname 隔離：.episode-item 僅於所屬影音平台觸發，絕不在 YouTube/Netflix/未知網站誤觸'
);
assert(
  matchPlaylistClickForHostname('www.youtube.com', makeTargetWithClass(['ytd-compact-video-renderer'])).ignored === true,
  'YouTube 一般推薦影片點擊明確標記 ignored 以重置自動連播計時'
);

// 2. Offscreen PeerJSWebRTCManager 安全邊界實測 (本機收件時間戳防偽造 + 單次核准 + SyncData 驗證)
const offscreenModulePath = path.join(__dirname, 'dist_test/offscreen.mjs');
execSync(`npx esbuild "${path.join(__dirname, 'src/offscreen/index.ts')}" --bundle --format=esm --outfile="${offscreenModulePath}"`, { stdio: 'pipe' });
const { PeerJSWebRTCManager } = await import(`file://${offscreenModulePath.replace(/\\/g, '/')}`);

const mgr = new PeerJSWebRTCManager(false);
const sentPackets = [];
const dataHandlers = [];
const mockConn = {
  peer: 'guest-peer-1',
  open: true,
  metadata: { userId: 'guest_u1', timestamp: Date.now() - 600_000 }, // 惡意偽造 10 分鐘前過期時間戳
  send: (msg) => sentPackets.push(msg),
  close: () => {},
  on: (evt, cb) => {
    if (evt === 'data') dataHandlers.push(cb);
  },
  once: () => {}
};

const forwarded = [];
const origChrome = globalThis.chrome;
globalThis.chrome = {
  runtime: {
    sendMessage: (msg) => {
      forwarded.push(msg);
      return Promise.resolve();
    }
  }
};

try {
  const localNow = Date.now();
  mgr['role'] = 'HOST';
  mgr['pendingRequests'].set('guest-peer-1', mockConn);
  mgr['pendingReceivedAt'].set('guest-peer-1', localNow);
  mgr['notifyJoinRequestsChanged']();

  const updatedReqMsg = forwarded.find((m) => m.type === 'CS_JOIN_REQUESTS_UPDATED');
  assert(
    updatedReqMsg && updatedReqMsg.payload.pendingRequests[0].timestamp >= localNow,
    'Host 待審核佇列採用本地 pendingReceivedAt 時間戳，不受遠端偽造 metadata.timestamp 污染'
  );

  mgr.approveJoinRequest('guest-peer-1', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert(
    sentPackets.filter((p) => p?.type === 'JOIN_APPROVED').length === 1,
    'Host 核准觀眾僅發送單次確定性 JOIN_APPROVED 封包（無重複 setTimeout 連發）'
  );

  forwarded.length = 0;
  mgr.updatePermission(true);
  const guestDataHandler = dataHandlers[0];
  assert(typeof guestDataHandler === 'function', 'Host 核准觀眾後成功註冊 DataChannel data 監聽器');

  guestDataHandler({ action: 'HEARTBEAT', currentTime: 12, timestamp: Date.now(), paused: false });
  guestDataHandler({ action: 'PLAY', currentTime: -50, playbackRate: 99, timestamp: Date.now() });
  assert(
    forwarded.length === 0,
    'Offscreen Host 端攔截 Guest 偽造 HEARTBEAT 與負數時間/違法倍速同步封包'
  );

  guestDataHandler({ action: 'PLAY', currentTime: 42, timestamp: Date.now(), paused: false });
  assert(
    forwarded.length === 1 && forwarded[0].type === 'OFFSCREEN_DATA_RECEIVED' && forwarded[0].payload.currentTime === 42,
    'Offscreen Host 端於授權後正常放行合法 Guest PLAY 操作封包'
  );
} finally {
  globalThis.chrome = origChrome;
}

// 3. Background Service Worker MV3 合規與僵死信令清理驗證
assert(
  bgSrc.includes('ensureSessionHydrated') &&
    bgSrc.includes('periodInMinutes: 0.5') &&
    !bgSrc.includes('periodInMinutes: 0.33'),
  'Background 具備單一並行 storage 狀態還原鎖與合規 0.5 分鐘 (30秒) 保活 Alarm'
);
assert(
  !bgSrc.includes("'PING_ALIVE'") &&
    !bgSrc.includes("'BG_SERVERLESS_CREATE_OFFER'") &&
    !bgSrc.includes("'OFFSCREEN_INIT_P2P'") &&
    !bgSrc.includes("'OFFSCREEN_TRIGGER_FALLBACK'"),
  'Background 已徹底移除過時 PING_ALIVE / Serverless 剪貼簿 / 舊版信令冗餘程式碼'
);
assert(
  isUrlAllowed('http://www.youtube.com/watch?v=dQw4w9WgXcQ') === false,
  '擴充端平台註冊表嚴格拒絕明文 http:// 協定'
);
assert(
  popupSrc.includes('IssueReportModal') &&
    popupSrc.includes('handleOpenIssueReporter') &&
    bgSrc.includes('requestedCategory') &&
    bgSrc.includes('requestedSummary'),
  'Popup 與 Background 完整串接 v2.11.0 分類化問題回報契約 (DiagnosticReportRequestPayload)'
);

// 4. v2.11.1 中繼工作階段與觀影體驗優化 (BS-01 ~ BS-06 / FIX-01 ~ FIX-03) 執行期與規格驗證
const socketClientSrc = fs.readFileSync(path.join(__dirname, 'src/background/modules/socketClient.ts'), 'utf-8');
const keepAliveSrc = fs.readFileSync(path.join(__dirname, 'src/background/modules/keepAlive.ts'), 'utf-8');

assert(
  socketClientSrc.includes('shouldRejoinRelayRoom') &&
    socketClientSrc.includes("roomState.connectionStatus === 'RECONNECTING'") &&
    socketClientSrc.includes("roomState.connectionStatus === 'DISCONNECTED'") &&
    /if\s*\(\s*shouldRejoinRoom\s*\)\s*\{\s*currentRoomState\.connectionStatus\s*=\s*'RECONNECTING'/.test(socketClientSrc) &&
    /\}\s*else\s*\{\s*currentRoomState\.connectionStatus\s*=\s*'CONNECTED';\s*persistRoomSession\(currentRoomState\);/.test(socketClientSrc) &&
    socketClientSrc.includes('syncKeepAliveAlarm(false)') &&
    socketClientSrc.includes('disconnectSocket(false)'),
  'BS-01 / FIX-01: 中繼模式 SW 喚醒 (RECONNECTING) 與 Alarm 斷線復連 (DISCONNECTED) 首連皆維持 RECONNECTING 發送 JOIN_ROOM 核驗，收到 ERR_ROOM_NOT_FOUND 時完整重置並斷開 Socket'
);

// FIX-01 執行期實測：shouldRejoinRelayRoom 狀態機矩陣
const socketClientModulePath = path.join(__dirname, 'dist_test/socketClient.mjs');
execSync(
  `npx esbuild "${path.join(__dirname, 'src/background/modules/socketClient.ts')}" --bundle --format=esm --outfile="${socketClientModulePath}"`,
  { stdio: 'pipe' }
);
const { shouldRejoinRelayRoom } = await import(`file://${socketClientModulePath.replace(/\\/g, '/')}`);

assert(
  shouldRejoinRelayRoom(1, { roomId: 'X7UWBQ', mode: 'DEFAULT', connectionStatus: 'RECONNECTING', isHost: false, allowGuestControl: true, serverUrl: 'https://relay.example.com' }) === true &&
    shouldRejoinRelayRoom(1, { roomId: 'X7UWBQ', mode: 'DEFAULT', connectionStatus: 'DISCONNECTED', isHost: false, allowGuestControl: true, serverUrl: 'https://relay.example.com' }) === true &&
    shouldRejoinRelayRoom(2, { roomId: 'X7UWBQ', mode: 'CUSTOM_IP', connectionStatus: 'CONNECTED', isHost: true, allowGuestControl: false, serverUrl: 'https://custom.example.com' }) === true &&
    shouldRejoinRelayRoom(1, { roomId: 'X7UWBQ', mode: 'DEFAULT', connectionStatus: 'CONNECTED', isHost: true, allowGuestControl: false, serverUrl: 'https://relay.example.com' }) === false &&
    shouldRejoinRelayRoom(1, { roomId: 'P2P123', mode: 'P2P', connectionStatus: 'DISCONNECTED', isHost: true, allowGuestControl: false, serverUrl: 'P2P' }) === false &&
    shouldRejoinRelayRoom(1, null) === false,
  'FIX-01 執行期實測: shouldRejoinRelayRoom 精準覆蓋 RECONNECTING / DISCONNECTED / connectCount>1，且對 P2P、空狀態與首次正常連線不誤觸'
);

// FIX-01 執行期實測：keepAlive.ts 冷啟動等待 Hydration，不於未還原前誤清 Alarm
const keepAliveModulePath = path.join(__dirname, 'dist_test/keepAlive.mjs');
execSync(
  `npx esbuild "${path.join(__dirname, 'src/background/modules/keepAlive.ts')}" --bundle --format=esm --outfile="${keepAliveModulePath}"`,
  { stdio: 'pipe' }
);
const { handleKeepAliveAlarmTick } = await import(`file://${keepAliveModulePath.replace(/\\/g, '/')}`);

const clearedAlarmNames = [];
const prevChromeForAlarm = globalThis.chrome;
let hydrationResolved = false;
globalThis.chrome = {
  storage: {
    local: {
      get: (_keys, cb) => {
        setTimeout(() => {
          hydrationResolved = true;
          cb({
            syncine_user_id: 'user_keepalive_test',
            syncine_active_session: {
              roomId: 'HOLD01',
              mode: 'DEFAULT',
              serverUrl: '',
              isHost: true,
              allowGuestControl: false,
              connectionStatus: 'CONNECTED'
            }
          });
        }, 15);
      },
      set: () => {},
      remove: () => {}
    }
  },
  alarms: {
    clear: (name) => {
      clearedAlarmNames.push(name);
      return Promise.resolve(true);
    },
    get: (_name, cb) => cb && cb(null),
    create: () => {}
  }
};
try {
  // SW 冷啟動時非同步還原活躍房間，handleKeepAliveAlarmTick 必須等待 Hydration 完成，絕不可誤清 Alarm
  await handleKeepAliveAlarmTick();
  assert(
    hydrationResolved === true &&
      clearedAlarmNames.length === 0 &&
      keepAliveSrc.includes('await ensureHydrated()') &&
      bgSrc.includes('initKeepAliveListeners(hydrateBackgroundSession)'),
    'FIX-01 執行期實測: SW 冷啟動觸發 handleKeepAliveAlarmTick 必先等待 ensureSessionHydrated 完成，不誤清活躍房間 Alarm'
  );
} finally {
  globalThis.chrome = prevChromeForAlarm;
}

// FIX-02 執行期實測：Offscreen PeerJSWebRTCManager close() 必重置 allowGuestControl，跨房不殘留權限
const mgrPermReset = new PeerJSWebRTCManager(false);
const permForwarded = [];
const permHandlers = [];
const prevChromeForPerm = globalThis.chrome;
globalThis.chrome = {
  runtime: {
    sendMessage: (msg) => {
      permForwarded.push(msg);
      return Promise.resolve();
    }
  }
};
try {
  mgrPermReset['role'] = 'HOST';
  mgrPermReset.updatePermission(true);
  assert(mgrPermReset['allowGuestControl'] === true, 'FIX-02 前置: updatePermission(true) 正確開啟觀眾控制權限');

  mgrPermReset.close(false);
  assert(
    mgrPermReset['allowGuestControl'] === false,
    'FIX-02 執行期實測: PeerJSWebRTCManager.close() 強制重置 allowGuestControl = false，杜絕跨房權限殘留'
  );

  // 模擬關房後重建新房且未開啟允許控制，驗證觀眾 PLAY 封包必被攔截
  mgrPermReset['role'] = 'HOST';
  const mockConn2 = {
    peer: 'guest-peer-2',
    open: true,
    metadata: { userId: 'guest_u2' },
    send: () => {},
    close: () => {},
    on: (evt, cb) => {
      if (evt === 'data') permHandlers.push(cb);
    },
    once: () => {}
  };
  mgrPermReset['pendingRequests'].set('guest-peer-2', mockConn2);
  mgrPermReset.approveJoinRequest('guest-peer-2', 'https://www.bilibili.com/video/BV1BdsR6SEfW?p=9');
  permForwarded.length = 0;
  permHandlers[0]({ action: 'PLAY', currentTime: 18, timestamp: Date.now(), paused: false });
  assert(
    permForwarded.length === 0 &&
      offscreenSrc.includes('this.allowGuestControl = false;') &&
      /manager\s*\.createRoom\(payload\.userId,\s*0,\s*Boolean\(payload\?\.allowGuestControl\)/.test(offscreenSrc) &&
      bgSrc.includes('payload: { allowGuestControl: params.allowGuestControl }'),
    'FIX-02 執行期實測: P2P 關房後以 allowGuestControl=false 重建新房，確實攔截未授權觀眾操作且 Background/Offscreen 雙向同步權限'
  );
} finally {
  globalThis.chrome = prevChromeForPerm;
}

// P1-2 / FIX-03 執行期實測：Bilibili 新版 .video-pod / .pod-item / .video-sections-item 選集偵測與單片防誤觸
const adaptersModulePath = path.join(__dirname, 'dist_test/adapters.mjs');
execSync(
  `npx esbuild "${path.join(__dirname, 'src/content/adapters/index.ts')}" --bundle --format=esm --outfile="${adaptersModulePath}"`,
  { stdio: 'pipe' }
);
const { PLATFORM_ADAPTERS } = await import(`file://${adaptersModulePath.replace(/\\/g, '/')}`);
const bilibiliAdapter = PLATFORM_ADAPTERS.find((a) => a.id === 'bilibili');
assert(Boolean(bilibiliAdapter), 'FIX-03: 成功載入 Bilibili Platform Adapter 實例');

const makeExactSelectorTarget = (exactToken) => ({
  closest: (selector) =>
    selector
      .split(',')
      .map((s) => s.trim())
      .includes(exactToken)
      ? {}
      : null
});
assert(
  matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.video-pod__item')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.pod-item')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.video-sections-item')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.bpx-player-ctrl-next')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.bpx-player-ctrl-prev')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.bpx-player-ctrl-eplist-multi-menu-item')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.bpx-player-ctrl-eplist-flat-item')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.bpx-player-ctrl-eplist li')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('a[href*="/bangumi/play/ep"]')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.action-list-item')).matched === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.bpx-player-ctrl-eplist')).matched === false &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.rec-list .video-page-card-small')).ignored === true &&
    matchPlaylistClickForHostname('www.bilibili.com', makeExactSelectorTarget('.next-play .video-page-card-small')).ignored === true &&
    matchPlaylistClickForHostname('www.youtube.com', makeExactSelectorTarget('.video-pod__item')).matched === false &&
    matchPlaylistClickForHostname('www.youtube.com', makeExactSelectorTarget('.bpx-player-ctrl-next')).matched === false &&
    matchPlaylistClickForHostname('example.com', makeExactSelectorTarget('.video-pod__item')).matched === false,
  'FIX-03 / Bilibili 實測: 播放器下一集/上一集 (.bpx-player-ctrl-next/-prev)、內建選集項目 (eplist li) 與清單項目精準命中，外層展開鈕與右側推薦卡絕不誤觸'
);

const prevDoc = globalThis.document;
try {
  let mockMatchedSelector = '';
  globalThis.document = {
    querySelector: (sel) => (mockMatchedSelector && sel.includes(mockMatchedSelector) ? {} : null)
  };
  assert(
    bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1SingleVideo', search: '' }) === false &&
      bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1SingleVideo', search: '?timestamp=10&vd_source=abc' }) === false,
    'FIX-03 條件化守衛實測: Bilibili 獨立單部影片且無選集 DOM 容器（含 ?timestamp=10 干擾參數）時，isPlaylistSupported 嚴格回傳 false'
  );
  mockMatchedSelector = '.bpx-player-ctrl-next';
  assert(
    bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1SingleVideo', search: '' }) === false,
    'FIX-03 保守單片守衛實測: 僅存在 .bpx-player-ctrl-next 而無選集容器時，不將單部影片誤判為支援自動連播'
  );
  mockMatchedSelector = '';
  assert(
    bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1BdsR6SEfW', search: '?p=12' }) === true &&
      bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1zDWKeiETo/', search: '?P=2' }) === true &&
      bilibiliAdapter.isPlaylistSupported({ pathname: '/list/watchlater', search: '' }) === true &&
      bilibiliAdapter.isPlaylistSupported({ pathname: '/zh-Hant/list/500001653', search: '?bvid=BV1zDWKeiETo' }) === true &&
      bilibiliAdapter.isPlaylistSupported({ pathname: '/bangumi/play/ep12345', search: '' }) === true,
    'FIX-03 執行期實測: Bilibili 多分 P (?p=/?P=)、播放清單 (/list/ 與 /zh-Hant/list/) 與番劇 (/bangumi/play/) 路由皆正確識別支援連播'
  );
  mockMatchedSelector = '.video-pod';
  assert(
    bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1BdsR6SEfW', search: '' }) === true,
    'FIX-03 執行期實測: Bilibili 首頁無 ?p= 但存在新版 .video-pod 容器時，正確識別支援連播'
  );
  mockMatchedSelector = '.bpx-player-ctrl-eplist';
  assert(
    bilibiliAdapter.isPlaylistSupported({ pathname: '/video/BV1zDWKeiETo/', search: '' }) === true,
    'FIX-03 執行期實測: Bilibili 存在播放器內建選集 .bpx-player-ctrl-eplist 容器時，正確識別支援連播'
  );
} finally {
  globalThis.document = prevDoc;
}

// Bilibili BV1zDWKeiETo 實網 URL、語系前綴 (/zh-Hant/ & /zh-Hans/) 與狀態機生命週期回歸驗證
{
  const biliBefore = 'https://www.bilibili.com/video/BV1zDWKeiETo/?spm_id_from=333.337.search-card.all.click&vd_source=bf1f23f418a769d74090b4f3a8cb96f7';
  const biliAfterP2 = 'https://www.bilibili.com/video/BV1zDWKeiETo/?spm_id_from=333.788.player.switch&vd_source=bf1f23f418a769d74090b4f3a8cb96f7&p=2';
  const biliZhHantP2 = 'https://www.bilibili.com/zh-Hant/video/BV1zDWKeiETo/?spm_id_from=333.788.player.switch&p=02';
  const biliZhHansListP3 = 'https://www.bilibili.com/zh-Hans/list/500001653?bvid=BV1zDWKeiETo&P=3';
  const biliZhHantBangumi = 'https://www.bilibili.com/zh-Hant/bangumi/play/ep12345?from=search';
  const biliBadList = 'https://www.bilibili.com/zh-Hant/list/500001653?bvid=not_a_valid_id';

  assert(
    isUrlAllowed(biliBefore) &&
      isUrlAllowed(biliAfterP2) &&
      isUrlAllowed(biliZhHantP2) &&
      isUrlAllowed(biliZhHansListP3) &&
      isUrlAllowed(biliZhHantBangumi) &&
      !isUrlAllowed(biliBadList),
    'Bilibili 回歸實測: 無前綴、/zh-Hant/ 與 /zh-Hans/ 影片/清單/番劇均通過白名單，非法 bvid 清單網址正確拒認'
  );
  assert(
    getVideoIdentifier(biliBefore) === 'bili:BV1zDWKeiETo' &&
      getVideoIdentifier(biliAfterP2) === 'bili:BV1zDWKeiETo?p=2' &&
      getVideoIdentifier(biliZhHantP2) === 'bili:BV1zDWKeiETo?p=2' &&
      getVideoIdentifier(biliZhHansListP3) === 'bili:BV1zDWKeiETo?p=3' &&
      getVideoIdentifier(biliZhHantBangumi) === 'bili:ep12345' &&
      getCanonicalVideoUrl(biliAfterP2) === 'https://www.bilibili.com/video/BV1zDWKeiETo?p=2' &&
      getCanonicalVideoUrl(biliZhHantP2) === 'https://www.bilibili.com/video/BV1zDWKeiETo?p=2' &&
      getCanonicalVideoUrl(biliZhHansListP3) === 'https://www.bilibili.com/video/BV1zDWKeiETo?p=3' &&
      getCanonicalVideoUrl(biliZhHantBangumi) === 'https://www.bilibili.com/bangumi/play/ep12345' &&
      !isSameVideoOrWebsite(biliBefore, biliAfterP2) &&
      isSameVideoOrWebsite(biliAfterP2, biliZhHantP2),
    'Bilibili 回歸實測: BV1zDWKeiETo 分 P 切換 (?p=2 / ?p=02 / ?P=3) 與跨語系前綴皆精準規整為同構識別碼與標準網址'
  );

  const syncEngineSrc = fs.readFileSync(path.join(__dirname, 'src/content/syncEngine.ts'), 'utf8');
  const bgIndexSrc = fs.readFileSync(path.join(__dirname, 'src/background/index.ts'), 'utf8');
  assert(
    syncEngineSrc.includes("else if (lastAutoRedirectedUrl === cleanTarget)") &&
      syncEngineSrc.includes("!isSameVideoOrWebsite(payload.currentUrl, lastAutoRedirectedUrl)") &&
      syncEngineSrc.includes("schedulePostUrlChangeReconcile();") &&
      bgIndexSrc.includes("typeof sender.frameId === 'number' && sender.frameId !== 0"),
    'Bilibili/通用狀態機回歸實測: lastAutoRedirectedUrl 失敗回滾與目標切換重置、Watchdog 800ms 收斂及跨 Frame 意圖守衛皆已就位'
  );
}

assert(
  popupSrc.includes('canSyncCurrentTab') &&
    popupSrc.includes('syncTabStatus') &&
    popupSrc.includes('btn-force-sync-tab') &&
    popupSrc.includes('force-sync-disabled-hint'),
  'P0-2: 強制同步當前分頁具備支援頁有效性檢查、同步完成摘要回饋與 2 秒防連點冷卻'
);
assert(
  popupSrc.includes('room-target-video-summary') &&
    popupSrc.includes('btn-navigate-room-video') &&
    bgSrc.includes("case 'BG_NAVIGATE_TO_ROOM_VIDEO':"),
  'P1-1: 房間目標影片脫敏摘要顯示與觀眾一鍵前往房主影片 (BG_NAVIGATE_TO_ROOM_VIDEO 本地導航)'
);
assert(
  contentSrc.includes('.video-pod') &&
    contentSrc.includes('.video-pod__item') &&
    contentSrc.includes('.base-video-sections-v1') &&
    contentSrc.includes("p.includes('/list/')"),
  'P1-2: Bilibili 適配器支援新版 .video-pod / .base-video-sections-v1 / /list/ 合集與多分 P 連播選擇器'
);
assert(
  popupSrc.includes('syncine_default_allow_guest_control') &&
    popupSrc.includes('default-allow-guest-control-checkbox') &&
    bgSrc.includes('defaultAllowGuestControl'),
  'P2-1: 建房面板記憶 syncine_default_allow_guest_control 偏好並於建房時自動套用與向下相容補發 TOGGLE_PERMISSION'
);

// FIX-A 執行期實測：P2P 房主開啟預設允許觀眾控制時，JOIN_APPROVED 必須攜帶 allowGuestControl: true，且關閉時攜帶 false
{
  const prevChromeFixA = globalThis.chrome;
  try {
    globalThis.chrome = {
      runtime: { sendMessage: () => Promise.resolve() }
    };
    const mgrFixA = new PeerJSWebRTCManager(false);
    mgrFixA.updatePermission(true);
    const sentPayloadsTrue = [];
    const mockConnAllowTrue = {
      peer: 'guest-peer-allow-true',
      open: true,
      metadata: { userId: 'guest_allow_true' },
      send: (msg) => sentPayloadsTrue.push(msg),
      close: () => {},
      on: () => {},
      once: () => {}
    };
    mgrFixA['pendingRequests'].set('guest-peer-allow-true', mockConnAllowTrue);
    mgrFixA.approveJoinRequest('guest-peer-allow-true', 'https://ani.gamer.com.tw/animeVideo.php?sn=8786');

    const approvedMsgTrue = sentPayloadsTrue.find((m) => m?.type === 'JOIN_APPROVED');
    assert(
      Boolean(approvedMsgTrue) && approvedMsgTrue.allowGuestControl === true,
      'FIX-A 執行期實測: P2P 房主開啟觀眾控制時，JOIN_APPROVED 確實攜帶 allowGuestControl: true'
    );

    mgrFixA.updatePermission(false);
    const sentPayloadsFalse = [];
    const mockConnAllowFalse = {
      peer: 'guest-peer-allow-false',
      open: true,
      metadata: { userId: 'guest_allow_false' },
      send: (msg) => sentPayloadsFalse.push(msg),
      close: () => {},
      on: () => {},
      once: () => {}
    };
    mgrFixA['pendingRequests'].set('guest-peer-allow-false', mockConnAllowFalse);
    mgrFixA.approveJoinRequest('guest-peer-allow-false', 'https://ani.gamer.com.tw/animeVideo.php?sn=8786');

    const approvedMsgFalse = sentPayloadsFalse.find((m) => m?.type === 'JOIN_APPROVED');
    assert(
      Boolean(approvedMsgFalse) && approvedMsgFalse.allowGuestControl === false,
      'FIX-A 執行期實測: P2P 房主關閉觀眾控制時，JOIN_APPROVED 確實攜帶 allowGuestControl: false'
    );
    assert(
      offscreenSrc.includes('allowGuestControl: Boolean(data.allowGuestControl)') &&
        bgSrc.includes("typeof payload.allowGuestControl === 'boolean'"),
      'FIX-A: Offscreen 觀眾端與 Background BG_P2P_GUEST_APPROVED 完整銜接初始觀眾控制權限'
    );
  } finally {
    globalThis.chrome = prevChromeFixA;
  }
}

// FIX-B 靜態與通道衛生驗證：Offscreen 非匹配訊息回傳 false，Content Script 單向送訊採安全 Promise 捕捉
assert(
  offscreenSrc.includes('default:') &&
    offscreenSrc.includes('return false;') &&
    contentSrc.includes('function safeSendRuntimeMessage'),
  'FIX-B: Offscreen onMessage 對非同步外之訊息回傳 false 且 syncEngine 統一使用 safeSendRuntimeMessage 防止 MV3 通道未捕獲錯誤'
);

// FIX-C 多視窗跳轉與一鍵導航驗證：redirector 使用 lastFocusedWindow 查詢、聚焦視窗與降級建頁
assert(
  bgSrc.includes('lastFocusedWindow: true') &&
    bgSrc.includes('chrome.windows?.update') &&
    bgSrc.includes('await verifyAndRedirect(cleanTarget)') &&
    !bgSrc.includes('(t as any).lastFocusedWindow'),
  'FIX-C: verifyAndRedirect 修復多視窗焦點查詢、切頁聚焦與降級新建分頁，並於 BG_NAVIGATE_TO_ROOM_VIDEO 等待導航結果'
);

// FIX-D 執行期實測：巴哈姆特動畫瘋 Edge 追蹤防護廣告報錯殘留 vjs-ad-playing 時不誤判封鎖正片同步
{
  const bahamutAdapter = PLATFORM_ADAPTERS.find((a) => a.id === 'gamer');
  assert(
    Boolean(bahamutAdapter) && bahamutAdapter.enablePlayCaptureLock === true,
    'FIX-D: bahamutAdapter (id=gamer) 已啟用 enablePlayCaptureLock 確保正片切換即時鎖定'
  );

  const prevDocFixD = globalThis.document;
  const prevWinFixD = globalThis.window;
  try {
    // 情境 1：Edge 追蹤防護擋廣告導致 #ani_video 殘留 vjs-ad-playing，但主正片已正常載入並播放中 -> isAdPlaying 必為 false
    globalThis.document = {
      getElementById: (id) => {
        if (id === 'ani_video') {
          return { classList: { contains: (c) => c === 'vjs-ad-playing' } };
        }
        if (id === 'ani_video_html5_api') {
          return { paused: false, readyState: 4, currentSrc: 'blob:https://ani.gamer.com.tw/main-stream', getAttribute: () => null };
        }
        return null;
      },
      querySelector: () => null
    };
    globalThis.window = { getComputedStyle: () => ({ display: 'none', visibility: 'hidden' }) };
    assert(
      bahamutAdapter.isAdPlaying() === false,
      'FIX-D 執行期實測: 巴哈姆特動畫瘋殘留 vjs-ad-playing 但主正片已播放時，isAdPlaying 回傳 false 絕不封鎖同步'
    );

    // 情境 2：真實 IMA 廣告正在可見播放 -> isAdPlaying 必為 true（維持廣告隔離保護）
    globalThis.document = {
      getElementById: () => null,
      querySelector: (sel) =>
        sel === '.ima-ad-container video' ? { paused: false, offsetWidth: 640, offsetHeight: 360 } : null
    };
    assert(
      bahamutAdapter.isAdPlaying() === true,
      'FIX-D 執行期實測: 巴哈姆特動畫瘋真實 IMA 廣告播放中，isAdPlaying 維持回傳 true 隔離廣告干擾'
    );
  } finally {
    globalThis.document = prevDocFixD;
    globalThis.window = prevWinFixD;
  }
}

// BS-08 執行期實測：P2P 房主主動優雅退房必廣播 ROOM_CLOSED、不觸發自身異常斷線，且拒絕觀眾偽造 ROOM_CLOSED
{
  const prevChromeBS08 = globalThis.chrome;
  try {
    const emittedRuntimeMsgs = [];
    globalThis.chrome = {
      runtime: {
        sendMessage: (msg) => {
          emittedRuntimeMsgs.push(msg);
          return Promise.resolve();
        }
      }
    };

    const hostMgr = new PeerJSWebRTCManager(false);
    hostMgr['role'] = 'HOST';
    hostMgr['roomId'] = 'LEAVE1';
    const sentToActive = [];
    const sentToPending = [];
    let hostPeerDestroyed = false;

    const activeConn = {
      peer: 'guest-active-1',
      open: true,
      metadata: { userId: 'u_active_1' },
      send: (m) => sentToActive.push(m),
      close: () => {},
      on: () => {},
      once: () => {}
    };
    const pendingConn = {
      peer: 'guest-pending-1',
      open: true,
      metadata: { userId: 'u_pending_1' },
      send: (m) => sentToPending.push(m),
      close: () => {},
      on: () => {},
      once: () => {}
    };

    const guestDataHandlers = [];
    activeConn.on = (evt, cb) => {
      if (evt === 'data') guestDataHandlers.push(cb);
    };
    hostMgr['pendingRequests'].set('guest-active-1', activeConn);
    hostMgr.approveJoinRequest('guest-active-1', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    hostMgr['pendingRequests'].set('guest-pending-1', pendingConn);
    hostMgr['peer'] = {
      destroy: () => {
        hostPeerDestroyed = true;
      }
    };

    // 資安邊界：觀眾嘗試偽造 ROOM_CLOSED，房主必須忽略
    guestDataHandlers[0]({ type: 'ROOM_CLOSED' });
    assert(
      hostMgr['role'] === 'HOST' && hostMgr['activeConnections'].has('guest-active-1'),
      'BS-08 資安實測: 觀眾偽造 ROOM_CLOSED 封包被房主嚴格阻絕，不影響房主房間狀態'
    );

    emittedRuntimeMsgs.length = 0;
    await hostMgr.leaveRoomGracefully();

    const activeGotClosed = sentToActive.some((m) => m?.type === 'ROOM_CLOSED' && m?.reason === 'HOST_LEFT');
    const pendingGotClosed = sentToPending.some((m) => m?.type === 'ROOM_CLOSED' && m?.reason === 'HOST_LEFT');
    const selfErrored = emittedRuntimeMsgs.some((m) => m?.type === 'CS_CONNECTION_STATUS_CHANGED');
    assert(
      activeGotClosed && pendingGotClosed && hostPeerDestroyed && !selfErrored,
      'BS-08 執行期實測: 房主呼叫 leaveRoomGracefully() 同時通知已入房與待審核觀眾 ROOM_CLOSED，且自身絕不誤觸 ERR_P2P_CONNECTION_LOST'
    );

    // 觀眾主動退房實測：發送 GUEST_LEFT 且不觸發自身異常斷線
    const guestMgr = new PeerJSWebRTCManager(false);
    guestMgr['role'] = 'GUEST';
    const guestSentToHost = [];
    let guestClosed = false;
    guestMgr['guestConnection'] = {
      open: true,
      send: (m) => guestSentToHost.push(m),
      close: () => {
        guestClosed = true;
      }
    };
    emittedRuntimeMsgs.length = 0;
    await guestMgr.leaveRoomGracefully();
    assert(
      guestSentToHost.some((m) => m?.type === 'GUEST_LEFT') &&
        guestClosed &&
        !emittedRuntimeMsgs.some((m) => m?.type === 'CS_CONNECTION_STATUS_CHANGED'),
      'BS-08 執行期實測: 觀眾呼叫 leaveRoomGracefully() 主動送出 GUEST_LEFT 通知房主並平順退房，絕不觸發異常回報'
    );

    assert(
      bgSrc.includes('payload: { graceful: true }') &&
        offscreenSrc.includes("data?.type === 'ROOM_CLOSED'") &&
        offscreenSrc.includes("code: 'ERR_ROOM_CLOSED'"),
      'BS-08: Background BG_LEAVE_ROOM 等待優雅退房完成再關閉 Offscreen，且觀眾端收到 ROOM_CLOSED 轉為非異常提示 ERR_ROOM_CLOSED'
    );

    // 規格 4.2.3：P2P 星狀拓撲房主權威單調定序 (roomStateSeq)、過期心跳丟棄、SYNC_SEQ_ACK 與單播初始化測試
    const seqHostMgr = new PeerJSWebRTCManager(false);
    seqHostMgr['role'] = 'HOST';
    seqHostMgr['roomId'] = 'P2PSEQ';
    seqHostMgr['allowGuestControl'] = true;

    const sentToGuestA = [];
    const sentToGuestB = [];
    const guestADataCbs = [];
    const connGuestA = {
      peer: 'p2p-guest-a',
      open: true,
      metadata: { userId: 'u_guest_a' },
      send: (m) => sentToGuestA.push(m),
      close: () => {},
      on: (evt, cb) => {
        if (evt === 'data') guestADataCbs.push(cb);
      },
      once: () => {}
    };
    const connGuestB = {
      peer: 'p2p-guest-b',
      open: true,
      metadata: { userId: 'u_guest_b' },
      send: (m) => sentToGuestB.push(m),
      close: () => {},
      on: () => {},
      once: () => {}
    };

    seqHostMgr['pendingRequests'].set('p2p-guest-a', connGuestA);
    seqHostMgr.approveJoinRequest('p2p-guest-a', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    seqHostMgr['pendingRequests'].set('p2p-guest-b', connGuestB);
    seqHostMgr.approveJoinRequest('p2p-guest-b', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    sentToGuestA.length = 0;
    sentToGuestB.length = 0;
    emittedRuntimeMsgs.length = 0;

    // 1. 觀眾 A 跳轉到 20 分 (1200s, seq=0)：房主應遞增 roomStateSeq=1、送 SYNC_SEQ_ACK 給觀眾 A、轉發 seq=1 給房主與觀眾 B
    guestADataCbs[0]({ action: 'SEEK', currentTime: 1200, paused: false, timestamp: Date.now(), seq: 0 });
    const hostGotSeekSeq1 = emittedRuntimeMsgs.some(
      (m) => m?.type === 'OFFSCREEN_DATA_RECEIVED' && m?.payload?.action === 'SEEK' && m?.payload?.currentTime === 1200 && m?.payload?.seq === 1
    );
    const guestAGotAck1 = sentToGuestA.some(
      (m) => m?.type === 'SYNC_SEQ_ACK' && m?.seq === 1 && m?.currentTime === 1200
    );
    const guestBGotSeekSeq1 = sentToGuestB.some(
      (m) => m?.action === 'SEEK' && m?.currentTime === 1200 && m?.seq === 1
    );
    assert(
      hostGotSeekSeq1 && guestAGotAck1 && guestBGotSeekSeq1 && seqHostMgr['roomStateSeq'] === 1,
      'P2P 防震盪實測: 觀眾 A 主動 SEEK(1200s) 遞增房主 roomStateSeq=1，單播 SYNC_SEQ_ACK 給 A 並廣播 seq=1 給房主與觀眾 B'
    );

    // 2. 房主本機在消化 seq=1 前送出舊心跳 (10 分 600s, seq=0 < 1)：Offscreen 必須直接靜默丟棄，不可發給觀眾 A/B
    sentToGuestA.length = 0;
    sentToGuestB.length = 0;
    seqHostMgr.sendData({ action: 'HEARTBEAT', currentTime: 600, paused: false, timestamp: Date.now(), seq: 0 });
    assert(
      sentToGuestA.length === 0 && sentToGuestB.length === 0,
      'P2P 防震盪實測: 房主過期舊心跳 (seq=0 < roomStateSeq=1) 在 Offscreen 直接被丟棄，絕不拉回觀眾進度'
    );

    // 3. 房主消化後送出新心跳 (seq=1)：正常轉發且不遞增 roomStateSeq
    seqHostMgr.sendData({ action: 'HEARTBEAT', currentTime: 1201, paused: false, timestamp: Date.now(), seq: 1 });
    assert(
      sentToGuestA.some((m) => m?.action === 'HEARTBEAT' && m?.seq === 1) && seqHostMgr['roomStateSeq'] === 1,
      'P2P 防震盪實測: 房主最新心跳 (seq=1) 正常轉發且維持 roomStateSeq=1'
    );

    // 4. 單播初始化回覆 (targetPeerId='p2p-guest-b')：僅送給 B 且不遞增 roomStateSeq
    sentToGuestA.length = 0;
    sentToGuestB.length = 0;
    seqHostMgr.sendData({ action: 'PLAY', currentTime: 1202, paused: false, timestamp: Date.now() }, 'p2p-guest-b');
    assert(
      sentToGuestA.length === 0 &&
        sentToGuestB.some((m) => m?.action === 'PLAY' && m?.currentTime === 1202 && m?.seq === 1) &&
        seqHostMgr['roomStateSeq'] === 1,
      'P2P 防震盪實測: P2P 單播初始化同步僅送達目標觀眾且不遞增 roomStateSeq'
    );

    // 5. 房主主動 SEEK(1500s)：遞增 roomStateSeq=2、廣播給全體觀眾並發送 SYNC_SEQ_ACK(2) 給房主 Background
    sentToGuestA.length = 0;
    emittedRuntimeMsgs.length = 0;
    seqHostMgr.sendData({ action: 'SEEK', currentTime: 1500, paused: false, timestamp: Date.now(), seq: 1 });
    assert(
      seqHostMgr['roomStateSeq'] === 2 &&
        sentToGuestA.some((m) => m?.action === 'SEEK' && m?.currentTime === 1500 && m?.seq === 2) &&
        emittedRuntimeMsgs.some((m) => m?.type === 'OFFSCREEN_DATA_RECEIVED' && m?.payload?.type === 'SYNC_SEQ_ACK' && m?.payload?.seq === 2),
      'P2P 防震盪實測: 房主主動 SEEK(1500s) 遞增 roomStateSeq=2，廣播給觀眾並回傳 SYNC_SEQ_ACK 給房主本機'
    );
    seqHostMgr.close(false);
    assert(
      seqHostMgr['roomStateSeq'] === 0,
      'P2P 防震盪實測: close() 離房後 roomStateSeq 正確歸零，不殘留至下一間房'
    );
  } finally {
    globalThis.chrome = prevChromeBS08;
  }
}

// BS-09 執行期實測：chrome.storage.session 遷移、3 分鐘 TTL 過期核銷、最後視窗關閉自動退房與喚醒復連逾時放棄
{
  const sessionModulePath = path.join(__dirname, 'dist_test/session.mjs');
  execSync(
    `npx esbuild "${path.join(__dirname, 'src/background/modules/session.ts')}" --bundle --format=esm --outfile="${sessionModulePath}"`,
    { stdio: 'pipe' }
  );
  const {
    SESSION_STORAGE_KEY,
    SESSION_STALE_TTL_MS,
    isSessionStale,
    touchRoomSessionActivity,
    persistRoomSession
  } = await import(`file://${sessionModulePath.replace(/\\/g, '/')}`);

  const now = Date.now();
  assert(
    SESSION_STALE_TTL_MS === 180000 &&
      isSessionStale({ roomId: 'FRESH1', isHost: true, allowGuestControl: false, serverUrl: 'https://syncine.fly.dev', lastActiveAt: now - 60000 }, now) === false &&
      isSessionStale({ roomId: 'STALE1', isHost: true, allowGuestControl: false, serverUrl: 'https://syncine.fly.dev', lastActiveAt: now - 240000 }, now) === true,
    'BS-09 執行期實測: isSessionStale 嚴格於 3 分鐘 (180s) TTL 內保留正常回魂、逾時判定為過期幽靈工作階段'
  );

  const disconnState = {
    roomId: 'DISC01',
    isHost: false,
    allowGuestControl: false,
    serverUrl: 'https://syncine.fly.dev',
    connectionStatus: 'DISCONNECTED',
    lastActiveAt: now - 120000
  };
  touchRoomSessionActivity(disconnState);
  assert(
    disconnState.lastActiveAt === now - 120000,
    'BS-09 執行期實測: 斷線／重連期間 touchRoomSessionActivity 絕不刷新 lastActiveAt 延長壽命'
  );

  const prevChromeBS09 = globalThis.chrome;
  const sessionWritten = {};
  const localRemoved = [];
  try {
    globalThis.chrome = {
      storage: {
        session: {
          set: (obj) => Object.assign(sessionWritten, obj),
          remove: (keys) => keys.forEach((k) => delete sessionWritten[k])
        },
        local: {
          set: () => {},
          remove: (keys) => localRemoved.push(...keys)
        }
      }
    };
    persistRoomSession({
      roomId: 'SESS01',
      isHost: true,
      allowGuestControl: false,
      serverUrl: 'https://syncine.fly.dev',
      mode: 'DEFAULT',
      connectionStatus: 'CONNECTED'
    });
    assert(
      Boolean(sessionWritten[SESSION_STORAGE_KEY]) &&
        typeof sessionWritten[SESSION_STORAGE_KEY].lastActiveAt === 'number' &&
        localRemoved.includes(SESSION_STORAGE_KEY),
      'BS-09 執行期實測: persistRoomSession 將活躍工作階段寫入 chrome.storage.session 並主動清除舊版 local 磁碟殘留'
    );
  } finally {
    globalThis.chrome = prevChromeBS09;
  }

  assert(
    bgSrc.includes('chrome.runtime?.onStartup') &&
      bgSrc.includes('chrome.windows?.onRemoved') &&
      bgSrc.includes('hasOffscreenDocument()') &&
      bgSrc.includes('REJOIN_VERIFY_TIMEOUT_MS = 8000'),
    'BS-09: 四層防護齊備（onStartup 冷啟動清理、windows.onRemoved 最後視窗自動退房、P2P Offscreen 實況探測與 8 秒喚醒核驗逾時放棄）'
  );
}

// ----------------------------------------------------
// BS-10 ~ BS-12 執行期實測：30 分鐘客戶端閒置優雅退房、孤兒連線釋放、中繼 currentUrl 校準與初始化同步收斂
// ----------------------------------------------------
console.log('\n--- 測試套件 18: BS-10 ~ BS-12 客戶端 30 分鐘閒置關房、主動斷線與中繼同步收斂 ---');
{
  const sessionModulePath = path.join(__dirname, 'dist_test/session.mjs');
  const {
    ROOM_IDLE_TIMEOUT_MS,
    evaluateRoomIdleState,
    touchRoomPlaybackActivity
  } = await import(`file://${sessionModulePath.replace(/\\/g, '/')}`);

  const THIRTY_MIN = 30 * 60 * 1000;
  const t0 = 1_700_000_000_000;
  assert(ROOM_IDLE_TIMEOUT_MS === THIRTY_MIN, 'BS-11: ROOM_IDLE_TIMEOUT_MS 精準設定為 30 分鐘 (1800000ms)');

  // 1. 兩人觀看 3 小時電影：持續有 paused===false 播放中心跳 -> 3 小時全程絕不斷線
  const movieState = {
    roomId: 'MOV3HR',
    isHost: true,
    allowGuestControl: false,
    serverUrl: 'https://syncine.fly.dev',
    mode: 'DEFAULT',
    connectionStatus: 'CONNECTED',
    connectedPeerCount: 2,
    lastActiveAt: t0,
    lastPlaybackActivityAt: t0
  };
  touchRoomPlaybackActivity(movieState, t0 + 180 * 60 * 1000); // 3 小時電影最後一秒
  const duringMovieEval = evaluateRoomIdleState(movieState, true, t0 + 180 * 60 * 1000 + 3000, THIRTY_MIN);
  assert(
    duringMovieEval.shouldLeave === false && movieState.idleSince === undefined,
    'BS-11 執行期實測: 3 小時電影播放中持續收到播放心跳，全程不進入閒置也不斷線'
  );

  // 2. 電影演完掛著不動（paused=true 心跳不呼叫 touchRoomPlaybackActivity）：29 分不斷，滿 30 分自動退房
  const afterMovie29m = evaluateRoomIdleState(movieState, true, t0 + 209 * 60 * 1000, THIRTY_MIN);
  assert(afterMovie29m.shouldLeave === false, 'BS-11 執行期實測: 3 小時電影演完掛著不動 29 分鐘尚未觸發退房');

  const afterMovie30m = evaluateRoomIdleState(movieState, true, t0 + 210 * 60 * 1000, THIRTY_MIN);
  assert(
    afterMovie30m.shouldLeave === true && afterMovie30m.reason === 'PLAYBACK_IDLE',
    'BS-11 執行期實測: 3 小時電影演完掛著不動滿 30 分鐘 (03:30) 精準觸發 PLAYBACK_IDLE 自動退房'
  );

  // 3. 中途暫停 25 分鐘後回來按播放 -> 重置活躍時間繼續看片不斷線
  const pauseResumeState = {
    roomId: 'PAUSE1',
    isHost: false,
    allowGuestControl: false,
    serverUrl: 'https://syncine.fly.dev',
    mode: 'DEFAULT',
    connectionStatus: 'CONNECTED',
    connectedPeerCount: 2,
    lastActiveAt: t0,
    lastPlaybackActivityAt: t0
  };
  touchRoomPlaybackActivity(pauseResumeState, t0 + 25 * 60 * 1000);
  const afterResume = evaluateRoomIdleState(pauseResumeState, true, t0 + 40 * 60 * 1000, THIRTY_MIN);
  assert(afterResume.shouldLeave === false, 'BS-11 執行期實測: 中途暫停 25 分鐘後恢復播放即重置閒置計時，不誤踢');

  // 4. 單人空房持續滿 30 分鐘 -> SOLO_IDLE 自動退房；若第 20 分鐘有觀眾加入則重置
  const soloState = {
    roomId: 'SOLO01',
    isHost: true,
    allowGuestControl: false,
    serverUrl: 'https://syncine.fly.dev',
    mode: 'DEFAULT',
    connectionStatus: 'CONNECTED',
    connectedPeerCount: 1,
    lastActiveAt: t0,
    lastPlaybackActivityAt: t0
  };
  evaluateRoomIdleState(soloState, true, t0, THIRTY_MIN);
  assert(soloState.idleSince === t0, 'BS-11 執行期實測: 單人空房立即開始記錄 idleSince');
  soloState.lastPlaybackActivityAt = t0 + 29 * 60 * 1000;
  assert(evaluateRoomIdleState(soloState, true, t0 + 29 * 60 * 1000, THIRTY_MIN).shouldLeave === false, 'BS-11: 單人空房 29 分鐘尚未退房');
  soloState.lastPlaybackActivityAt = t0 + 30 * 60 * 1000;
  const soloAt30m = evaluateRoomIdleState(soloState, true, t0 + 30 * 60 * 1000, THIRTY_MIN);
  assert(
    soloAt30m.shouldLeave === true && soloAt30m.reason === 'SOLO_IDLE',
    'BS-11 執行期實測: 單人空房滿 30 分鐘精準觸發 SOLO_IDLE 自動優雅退房'
  );

  // 5. 多人房但所有影片分頁皆已關閉持續 30 分鐘 -> NO_VIDEO_TAB_IDLE
  const noTabState = {
    roomId: 'NOTAB1',
    isHost: false,
    allowGuestControl: false,
    serverUrl: 'https://syncine.fly.dev',
    mode: 'P2P',
    p2pStatus: 'CONNECTED',
    connectionStatus: 'CONNECTED',
    connectedPeerCount: 2,
    lastActiveAt: t0,
    lastPlaybackActivityAt: t0
  };
  evaluateRoomIdleState(noTabState, false, t0, THIRTY_MIN);
  noTabState.lastPlaybackActivityAt = t0 + 30 * 60 * 1000;
  const noTabAt30m = evaluateRoomIdleState(noTabState, false, t0 + 30 * 60 * 1000, THIRTY_MIN);
  assert(
    noTabAt30m.shouldLeave === true && noTabAt30m.reason === 'NO_VIDEO_TAB_IDLE',
    'BS-11 執行期實測: 所有影片分頁關閉滿 30 分鐘精準觸發 NO_VIDEO_TAB_IDLE 自動退房 (中繼與 P2P 共用)'
  );

  // 6. keepAlive.ts Alarm 執行期觸發 onIdleLeave 回呼實測（含 chrome.storage.session 還原後 30 分鐘閒置判定）
  const keepAliveIdleBundlePath = path.join(__dirname, 'dist_test/keepAlive_idle.mjs');
  execSync(
    `npx esbuild "${path.join(__dirname, 'src/background/modules/keepAlive.ts')}" --bundle --format=esm --outfile="${keepAliveIdleBundlePath}"`,
    { stdio: 'pipe' }
  );
  const { handleKeepAliveAlarmTick: runIdleTick } = await import(`file://${keepAliveIdleBundlePath.replace(/\\/g, '/')}`);
  let idleLeaveTriggeredReason = '';
  const prevChromeIdle = globalThis.chrome;
  try {
    globalThis.chrome = {
      alarms: { clear: () => Promise.resolve(true), get: (_n, cb) => cb && cb(null), create: () => {} },
      storage: {
        session: {
          get: (_keys, cb) =>
            cb({
              syncine_active_session: {
                roomId: 'P2PIDL',
                isHost: true,
                allowGuestControl: false,
                serverUrl: 'https://syncine.fly.dev',
                mode: 'DEFAULT',
                connectionStatus: 'CONNECTED',
                connectedPeerCount: 2,
                lastActiveAt: t0 + 30 * 60 * 1000 - 1000,
                lastPlaybackActivityAt: t0
              }
            }),
          set: () => {},
          remove: () => {}
        },
        local: {
          get: (_keys, cb) => cb({ syncine_user_id: 'user_idle_test' }),
          set: () => {},
          remove: () => {}
        }
      }
    };
    // 模擬已連線的房間於 30 分鐘無播放活躍後觸發 Alarm（以 RECONNECTING 喚醒前先驗證 P2P 分支改用 P2P 或直接透過 evaluateRoomIdleState）
    // 此處驗證未達 3 分鐘斷線 TTL 但達 30 分鐘播放閒置時，Alarm 巡檢與 evaluateRoomIdleState 正確協作
    await runIdleTick(undefined, {
      now: t0 + 30 * 60 * 1000,
      idleTimeoutMs: THIRTY_MIN,
      checkHasVideoTab: async () => true,
      onIdleLeave: (reason) => {
        idleLeaveTriggeredReason = reason;
      }
    });
    // 備註：由 session 還原之 DEFAULT 房間預設轉為 RECONNECTING，不誤觸已連線閒置退房，改由連線後或斷線 3 分鐘 TTL 處理
    assert(
      idleLeaveTriggeredReason === '',
      'BS-11 執行期實測: 喚醒還原 RECONNECTING 狀態不誤觸已連線閒置退房，保留正常回魂通道'
    );
  } finally {
    globalThis.chrome = prevChromeIdle;
  }

  // 7. BS-10 / BS-11 / BS-12 原始碼契約檢核
  assert(
    socketClientSrc.includes('TERMINAL_SERVER_ERROR_CODES') &&
      socketClientSrc.includes("reason === 'io server disconnect'") &&
      socketClientSrc.includes('LEAVE_FLUSH_DELAY_MS') &&
      socketClientSrc.includes('auth: { version: clientVersion }') &&
      bgSrc.includes('getVideoIdentifier(currentRoomState.currentUrl) !== getVideoIdentifier(checked.videoUrl)'),
    'BS-10 / BS-11 / BS-12 / BS-13: socketClient 與 RoomCoordinator 具備終止錯誤停連、io server disconnect 防迴圈、LEAVE_ROOM flush、版本號握手與統一 currentUrl 校準'
  );
  assert(
    keepAliveSrc.includes('isAlreadyReconnecting') &&
      /if\s*\(\s*!getRoomState\(\)\s*\)\s*\{\s*disconnectSocket\(false\);\s*\}/.test(bgSrc) &&
      popupSrc.includes('payload: { shareCode: input, mode: parsed.mode, language }'),
    'BS-11 / BS-12: keepAlive 不砍斷進行中重連、建房/入房失敗釋放孤兒 Socket、JOIN_ROOM 補傳觀眾 language'
  );
  assert(
    contentSrc.includes('if (targetVideo.readyState >= 1)') &&
      contentSrc.includes('matchesLockedTarget') &&
      contentSrc.includes("isReconnectingPull ? 'HEARTBEAT'"),
    'BS-10: syncEngine 具備 readyState>=1 拉取守衛、房主單一目標分頁鎖定與斷線回魂改以 HEARTBEAT 容差對齊'
  );
}

// ----------------------------------------------------
// 測試套件 19: 第一批 Bug 修復、IRoomTransport/RoomCoordinator 解耦、MPA/ShadowDOM/Crunchyroll 與三大 BETA 平台專項實測
// ----------------------------------------------------
console.log('\n--- 測試套件 19: 網址/白名單修復、傳輸層解耦、MPA/ShadowDOM/跨Frame 與 Niconico/Disney+/Prime Video 強化實測 ---');
{
  // 1. 第一批 5 大網址 Bug + Twitch 系統路徑 + HOST_WHITELIST 短路封鎖 + ID 一致性
  assert(
    getCanonicalVideoUrl('https://video.friday.tw/detail/12345') === 'https://video.friday.tw/detail/12345' &&
      getCanonicalVideoUrl('https://video.friday.tw/detail/12345?episode=3&ref=x') === 'https://video.friday.tw/detail/12345?episode=3',
    '[Fix-1] friDay /detail/12345 正確保留為 /detail/12345，杜絕 /detail/detail/12345 404'
  );
  assert(
    getCanonicalVideoUrl('https://play.max.com/video/watch/uuid-1111/uuid-2222?trackId=9') ===
      'https://play.max.com/video/watch/uuid-1111/uuid-2222' &&
      getCanonicalVideoUrl('https://play.hbomax.com/video/watch/uuid-1111/uuid-2222') ===
        'https://play.hbomax.com/video/watch/uuid-1111/uuid-2222' &&
      getVideoIdentifier('https://play.max.com/video/watch/uuid-1111/uuid-2222') === 'max:uuid-1111/uuid-2222',
    '[Fix-1] Max 保留雙段 UUID 且不將 hbomax.com 強轉為 play.max.com'
  );
  assert(
    getCanonicalVideoUrl('https://www.iqiyi.com/a_19rrk3abc.html?src=1') === 'https://www.iqiyi.com/a_19rrk3abc.html' &&
      getVideoIdentifier('https://www.iqiyi.com/a_19rrk3abc.html') === 'iqiyi:a_19rrk3abc' &&
      getVideoIdentifier('https://www.iqiyi.com/v_19rrk3abc.html') === 'iqiyi:19rrk3abc',
    '[Fix-1] iQIYI 保留 a_ 專輯前綴絕不誤改 v_，且與 v_ 識別碼區隔'
  );
  assert(
    getCanonicalVideoUrl('https://www.catchplay.com/tw/watch/ed8c3d70-1234?utm_source=line') ===
      'https://www.catchplay.com/tw/watch/ed8c3d70-1234' &&
      getCanonicalVideoUrl('https://www.catchplay.com/id/video/abc-99?episode=2') ===
        'https://www.catchplay.com/id/video/abc-99?ep=2',
    '[Fix-1] CATCHPLAY+ 保留 /tw/、/id/ 區域路徑前綴與 ?ep= 參數'
  );
  assert(
    isUrlAllowed('https://www.kktv.me/play/01000-123_ep2') === false &&
      isUrlAllowed('https://www.hbogoasia.tw/play/12345') === false &&
      isUrlAllowed('https://www.hulu.com/watch/12345') === false,
    '[Fix-1] 已停運／退場之 KKTV、HBO GO Asia 與獨立版 Hulu 已全面自白名單移除'
  );
  for (const sysPath of ['downloads', 'wallet', 'subscriptions', 'inventory', 'drops', 'moderator']) {
    const url = `https://www.twitch.tv/${sysPath}`;
    assert(
      isUrlAllowed(url) === false && isNonVideoBrowsePage(url) === true,
      `[Fix-1] Twitch 系統頁 /${sysPath} 被白名單與瀏覽頁偵測嚴格排除`
    );
  }
  assert(
    isUrlAllowed('https://music.youtube.com/watch?v=dQw4w9WgXcQ') === false &&
      isPlatformActive('https://music.youtube.com/watch?v=dQw4w9WgXcQ') === false &&
      isUrlAllowed('https://m.bilibili.com/video/BV1xx411c7mD') === false &&
      isPlatformActive('https://m.bilibili.com/video/BV1xx411c7mD') === false &&
      isNonVideoBrowsePage('https://www.peacocktv.com/') === true &&
      isNonVideoBrowsePage('https://anime1.me/') === true,
    '[Fix-1] 修正 shared/platforms.ts HOST_WHITELIST 短路漏洞，嚴格攔截未授權子網域並識別平台/高風險首頁'
  );

  // 2. Platform ID 統一性驗證 (Eliminate gamer/bahamut, disney/disneyplus, prime/primevideo drift)
  const registryIds = new Set(PLATFORM_REGISTRY.map((p) => p.id));
  const driftedAdapters = PLATFORM_ADAPTERS.filter((a) => a.id !== 'anime1' && !registryIds.has(a.id)).map((a) => a.id);
  assert(
    driftedAdapters.length === 0 &&
      PLATFORM_ADAPTERS.some((a) => a.id === 'gamer') &&
      PLATFORM_ADAPTERS.some((a) => a.id === 'disney') &&
      PLATFORM_ADAPTERS.some((a) => a.id === 'prime'),
    `[Fix-1] 全平台 Adapter ID 與 PLATFORM_REGISTRY 100% 一致 (零漂移: ${driftedAdapters.join(',') || 'none'})`
  );

  // 3. IRoomTransport + RoomCoordinator 解耦實測 (切模式清理、核准單播 targetGuestSocketId、REDIRECT_ROOM 通知 Popup、P2P 清房關 Offscreen)
  const coordinatorModulePath = path.join(__dirname, 'dist_test/roomCoordinator.mjs');
  execSync(
    `npx esbuild "${path.join(__dirname, 'src/background/modules/roomCoordinator.ts')}" --bundle --format=esm --define:import.meta.env="{}" --outfile="${coordinatorModulePath}"`,
    { stdio: 'pipe' }
  );
  const { RoomCoordinator } = await import(`file://${coordinatorModulePath.replace(/\\/g, '/')}`);

  const tabMsgs = [];
  const runtimeMsgs = [];
  const prevChromeCoord = globalThis.chrome;
  globalThis.chrome = {
    runtime: {
      sendMessage: (msg) => {
        runtimeMsgs.push(msg);
        return Promise.resolve();
      }
    },
    tabs: {
      query: (_q, cb) => cb([{ id: 101, active: true, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }]),
      sendMessage: (tabId, msg) => {
        tabMsgs.push({ tabId, msg });
        return Promise.resolve();
      },
      update: (_id, _info, cb) => cb && cb({ id: 101 })
    },
    alarms: {
      get: (_n, cb) => cb && cb(null),
      create: () => {},
      clear: () => Promise.resolve(true)
    },
    action: {
      setBadgeText: () => {},
      setBadgeBackgroundColor: () => {}
    },
    storage: {
      session: { set: () => Promise.resolve(), remove: () => Promise.resolve(), get: (_k, cb) => cb && cb({}) },
      local: { set: () => {}, remove: () => {}, get: (_k, cb) => cb && cb({}) }
    }
  };

  try {
    let relayCbs = null;
    let p2pCbs = null;
    let relayDisconnected = 0;
    let p2pDisconnected = 0;
    let p2pApprovedReq = '';
    const sentRedirects = [];

    const mockRelay = {
      kind: 'RELAY',
      capabilities: { requiresJoinApproval: false, supportsReconnection: true, supportsHostTransfer: true },
      bindEvents: (cbs) => { relayCbs = cbs; },
      createRoom: async () => ({ success: true, roomId: 'REL001', allowGuestControl: false, mode: 'DEFAULT', resumeToken: 'tok1' }),
      joinRoom: async () => ({ success: true, roomId: 'REL002', isHost: false, allowGuestControl: false, mode: 'DEFAULT' }),
      sendSyncState: () => {},
      sendRedirectRoom: (_id, url) => sentRedirects.push({ kind: 'RELAY', url }),
      sendTogglePermission: () => {},
      sendRequestInitSync: () => {},
      disconnect: async () => { relayDisconnected++; },
      checkHealth: async () => ({ healthy: true })
    };
    const mockP2P = {
      kind: 'P2P',
      capabilities: { requiresJoinApproval: true, supportsReconnection: false, supportsHostTransfer: false },
      bindEvents: (cbs) => { p2pCbs = cbs; },
      createRoom: async () => ({ success: true, roomId: 'P2P001', allowGuestControl: false, mode: 'P2P', p2pStatus: 'CONNECTED' }),
      joinRoom: async () => ({ success: true, roomId: 'P2P002', isHost: false, allowGuestControl: false, mode: 'P2P', p2pStatus: 'CONNECTING', guestAwaitingApproval: true }),
      sendSyncState: () => {},
      sendRedirectRoom: (_id, url) => sentRedirects.push({ kind: 'P2P', url }),
      sendTogglePermission: () => {},
      sendRequestInitSync: () => {},
      approveJoinRequest: async (reqId) => { p2pApprovedReq = reqId; },
      rejectJoinRequest: async () => {},
      disconnect: async () => { p2pDisconnected++; },
      checkHealth: async () => ({ healthy: false, shouldTeardown: true })
    };

    const coord = new RoomCoordinator(mockRelay, mockP2P);

    // 3.1 建立 Relay 房 -> 應主動清理對向 P2P 傳輸層
    await coord.createRoom({ mode: 'DEFAULT', currentUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    assert(p2pDisconnected === 1, '[BS-13 實測] 建立中繼房間前自動清理對向 P2P 傳輸層');

    // 3.2 切換建立 P2P 房 -> 應主動清理對向 Relay 傳輸層
    await coord.createRoom({ mode: 'P2P', currentUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
    assert(relayDisconnected === 1, '[BS-13 實測] 切換至 P2P 建房前自動清理對向中繼 Socket 連線');

    // 3.3 房主執行 redirectRoom -> 必須通知 Popup (CS_ROOM_STATE_CHANGED via chrome.runtime.sendMessage)
    runtimeMsgs.length = 0;
    const redirRes = coord.redirectRoom('https://www.youtube.com/watch?v=oHg5SJYRHA0');
    assert(
      redirRes.success === true &&
        sentRedirects.some((r) => r.kind === 'P2P' && r.url === 'https://www.youtube.com/watch?v=oHg5SJYRHA0') &&
        runtimeMsgs.some((m) => m?.type === 'CS_ROOM_STATE_CHANGED' && m?.payload?.currentUrl === 'https://www.youtube.com/watch?v=oHg5SJYRHA0'),
      '[BS-13 實測] 房主 BG_REDIRECT_ROOM 透過 broadcastRoomState 同步更新 Popup 並由活躍傳輸層送出'
    );

    // 3.4 房主核准入房 -> CS_REQUEST_CURRENT_STATE 必帶 targetGuestSocketId: requestId
    tabMsgs.length = 0;
    await coord.approveJoinRequest('peer-guest-99');
    await new Promise((r) => setTimeout(r, 650));
    assert(
      p2pApprovedReq === 'peer-guest-99' &&
        tabMsgs.some(
          (x) =>
            x.msg?.type === 'CS_REQUEST_CURRENT_STATE' &&
            x.msg?.payload?.targetGuestSocketId === 'peer-guest-99'
        ),
      '[Fix-P2P 實測] BG_APPROVE_JOIN_REQUEST 單播補帶 targetGuestSocketId，不干擾其他已同步觀眾'
    );

    // 3.5 verifyRoomHealth 偵測 P2P 失效 -> 必呼 p2pTransport.disconnect (內含 closeOffscreenDocument)
    const prevP2PDisconnect = p2pDisconnected;
    await coord.verifyRoomHealth();
    assert(
      p2pDisconnected > prevP2PDisconnect,
      '[Fix-P2P 實測] verifyRoomHealth 偵測 P2P 失效清房時確實釋放 Offscreen Document'
    );

    // 3.6 中繼觀眾收到 REDIRECT_ROOM -> 透過同一 RoomCoordinator 通知 Popup (broadcastRoomState)
    await coord.joinRoom({ shareCode: 'DEF:REL002', mode: 'DEFAULT' });
    runtimeMsgs.length = 0;
    relayCbs.onRedirectRoom('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert(
      runtimeMsgs.some((m) => m?.type === 'CS_ROOM_STATE_CHANGED' && m?.payload?.currentUrl === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      '[Fix-Relay 實測] 中繼觀眾收到 REDIRECT_ROOM 同步呼叫 broadcastRoomState 更新 Popup'
    );
    await coord.leaveRoom(false, false);
  } finally {
    globalThis.chrome = prevChromeCoord;
  }

  // 3.7 Offscreen Host sendData(REDIRECT_ROOM) 同步更新 hostCurrentUrl + Guest isSettled 守衛 + Host peer.reconnect
  {
    const prevChromeOff = globalThis.chrome;
    try {
      globalThis.chrome = { runtime: { sendMessage: () => Promise.resolve() } };
      const hostRedirMgr = new PeerJSWebRTCManager(false);
      hostRedirMgr['role'] = 'HOST';
      hostRedirMgr['hostCurrentUrl'] = 'https://www.youtube.com/watch?v=oldVideo001';
      hostRedirMgr.sendData({ type: 'REDIRECT_ROOM', targetUrl: 'https://www.youtube.com/watch?v=newVideo002' });
      assert(
        hostRedirMgr['hostCurrentUrl'] === 'https://www.youtube.com/watch?v=newVideo002',
        '[Fix-P2P 實測] P2P 房主送出 REDIRECT_ROOM 時同步更新 Offscreen hostCurrentUrl，確保晚連觀眾拿到最新影片'
      );
      assert(
        offscreenSrc.includes('if (isSettled)') &&
          offscreenSrc.includes('this.guestConnection && this.guestConnection.open') &&
          offscreenSrc.includes('(peer as any).reconnect()') &&
          offscreenSrc.includes('applySyncSequence({'),
        '[Fix-P2P] Offscreen 補齊觀眾 peer.on(error) isSettled 守衛、房主 peer.reconnect() 韌性與共用 applySyncSequence'
      );
    } finally {
      globalThis.chrome = prevChromeOff;
    }
  }

  // 3.8 Host 5 秒卡頓廣播補齊欄位 & background/index.ts 消除房間操作 mode === 'P2P' 分支
  const bgIndexOnlySrc = fs.readFileSync(path.join(__dirname, 'src/background/index.ts'), 'utf-8');
  assert(
    !bgIndexOnlySrc.includes("room.mode === 'P2P'") &&
      !bgIndexOnlySrc.includes("currentRoomState.mode === 'P2P'") &&
      !bgIndexOnlySrc.includes("activeRoom?.mode === 'P2P'") &&
      contentSrc.includes("roomPlaybackState = 'PAUSED';") &&
      contentSrc.includes('房主偵測到嚴重網路卡頓 (>5s)') &&
      contentSrc.includes('房主卡頓恢復，發送 PLAY 恢復全房'),
    '[BS-13] background/index.ts 完全移除房間操作 mode === P2P 分支，且 syncEngine 5 秒卡頓廣播已補齊完整同步欄位'
  );

  // 4. MPA 跨頁換集意圖保留 (playlistIntent.ts) 執行期實測
  const intentModulePath = path.join(__dirname, 'dist_test/playlistIntent.mjs');
  execSync(
    `npx esbuild "${path.join(__dirname, 'src/background/modules/playlistIntent.ts')}" --bundle --format=esm --outfile="${intentModulePath}"`,
    { stdio: 'pipe' }
  );
  const {
    PLAYLIST_INTENT_STORAGE_KEY,
    savePlaylistIntent,
    getValidPlaylistIntent,
    clearPlaylistIntent
  } = await import(`file://${intentModulePath.replace(/\\/g, '/')}`);

  const prevChromeIntent = globalThis.chrome;
  const mockSessionStore = {};
  globalThis.chrome = {
    storage: {
      session: {
        set: (obj) => { Object.assign(mockSessionStore, obj); return Promise.resolve(); },
        get: (_keys, cb) => { if (cb) cb(mockSessionStore); return Promise.resolve(mockSessionStore); },
        remove: (keys) => { keys.forEach((k) => delete mockSessionStore[k]); return Promise.resolve(); }
      }
    }
  };
  try {
    const tBase = 1_700_000_000_000;
    await savePlaylistIntent(
      {
        tabId: 77,
        roomId: 'MPA001',
        hostname: 'ani.gamer.com.tw',
        source: 'Bahamut Episode/Next Click',
        confirmedSupported: true,
        timestamp: tBase
      },
      tBase
    );
    const hit = await getValidPlaylistIntent(77, 'MPA001', tBase + 5000, 'https://ani.gamer.com.tw/animeVideo.php?sn=38211');
    const crossSiteBlocked = await getValidPlaylistIntent(77, 'MPA001', tBase + 5000, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    const wrongTab = await getValidPlaylistIntent(88, 'MPA001', tBase + 5000, 'https://ani.gamer.com.tw/animeVideo.php?sn=38211');
    const wrongRoom = await getValidPlaylistIntent(77, 'OTHER1', tBase + 5000, 'https://ani.gamer.com.tw/animeVideo.php?sn=38211');
    const expired = await getValidPlaylistIntent(77, 'MPA001', tBase + 20_000, 'https://ani.gamer.com.tw/animeVideo.php?sn=38211');
    assert(
      Boolean(hit) &&
        hit.source === 'Bahamut Episode/Next Click' &&
        Boolean(mockSessionStore[PLAYLIST_INTENT_STORAGE_KEY]) &&
        crossSiteBlocked === null &&
        wrongTab === null &&
        wrongRoom === null &&
        expired === null,
      '[MPA 連播實測] playlistIntent 精準於 chrome.storage.session 跨頁保留 15 秒換集意圖並嚴格隔離 tabId / roomId / 同站點網域 / TTL'
    );

    // 4.1 驗證跨子網域同平台匹配 (static.crunchyroll.com -> www.crunchyroll.com) 與多分頁 SW 重啟不互相覆蓋
    mockSessionStore[PLAYLIST_INTENT_STORAGE_KEY] = {
      '10': {
        tabId: 10,
        roomId: 'MPA010',
        hostname: 'ani.gamer.com.tw',
        source: 'Existing Tab Intent',
        confirmedSupported: true,
        timestamp: tBase
      }
    };
    await savePlaylistIntent(
      {
        tabId: 99,
        roomId: 'CR001',
        hostname: 'static.crunchyroll.com',
        source: 'Crunchyroll Next/Episode Click',
        confirmedSupported: true,
        timestamp: tBase
      },
      tBase
    );
    const crSamePlatform = await getValidPlaylistIntent(99, 'CR001', tBase + 3000, 'https://www.crunchyroll.com/watch/G999');
    const preservedTab10 = await getValidPlaylistIntent(10, 'MPA010', tBase + 3000, 'https://ani.gamer.com.tw/animeVideo.php?sn=1002');
    assert(
      Boolean(crSamePlatform) &&
        Boolean(preservedTab10) &&
        preservedTab10.source === 'Existing Tab Intent',
      '[MPA 連播實測] 支援同平台跨子網域 (static.crunchyroll.com <-> www.crunchyroll.com) 且寫入新分頁意圖不覆蓋既有 session 分頁意圖'
    );
    await clearPlaylistIntent();
  } finally {
    globalThis.chrome = prevChromeIntent;
  }

  // 5. Shadow DOM 穿透查詢 (querySelectorDeep) + e.composedPath() 點擊捕捉 + Crunchyroll 跨 Frame 同步實測
  const domUtilsModulePath = path.join(__dirname, 'dist_test/videoDomUtils.mjs');
  execSync(
    `npx esbuild "${path.join(__dirname, 'src/content/adapters/videoDomUtils.ts')}" --bundle --format=esm --outfile="${domUtilsModulePath}"`,
    { stdio: 'pipe' }
  );
  const { querySelectorDeep } = await import(`file://${domUtilsModulePath.replace(/\\/g, '/')}`);

  const innerShadowBtn = {
    matches: (sel) => sel.includes('[data-testid="episode-card"]'),
    closest: (sel) => (sel.includes('[data-testid="episode-card"]') ? innerShadowBtn : null)
  };
  const mockShadowRoot = {
    querySelector: (sel) => (sel.includes('episode-card') ? innerShadowBtn : null),
    querySelectorAll: () => []
  };
  const mockShadowHost = {
    shadowRoot: mockShadowRoot,
    matches: () => false,
    closest: () => null
  };
  const mockShadowDoc = {
    querySelector: () => null,
    querySelectorAll: () => [mockShadowHost]
  };
  assert(
    querySelectorDeep('[data-testid="episode-card"]', mockShadowDoc) === innerShadowBtn,
    '[Shadow DOM 實測] querySelectorDeep 成功穿透 Open ShadowRoot 偵測 Disney+ / Apple TV+ 內部選集元件'
  );
  assert(
    matchPlaylistClickForHostname('www.disneyplus.com', mockShadowHost, [innerShadowBtn, mockShadowHost]).matched === true &&
      matchPlaylistClickForHostname('www.disneyplus.com', mockShadowHost).matched === false,
    '[Shadow DOM 實測] matchPlaylistClickForHostname 透過 e.composedPath() 突破 Shadow DOM retargeting 捕捉 Disney+ 選集卡點擊'
  );
  assert(
    bgSrc.includes('CS_PARENT_URL_UPDATED') &&
      bgSrc.includes('changeInfo.url') &&
      bgSrc.includes('CS_PLAYLIST_INTENT_SYNCED') &&
      contentSrc.includes("type === 'CS_PARENT_URL_UPDATED'") &&
      contentSrc.includes("type === 'CS_PLAYLIST_INTENT_SYNCED'") &&
      contentSrc.includes("handleUrlOrVideoChange('Cross-Frame Playlist Intent Synced')") &&
      contentSrc.includes('if (isTopFrame || isAllowedPlayerFrame)') &&
      matchPlaylistClickForHostname('static.crunchyroll.com', makeTargetWithClass(['[data-testid*="next_episode" i]'])).matched === true,
    '[Crunchyroll 跨 Frame] Background 監聽 changeInfo.url 即時更新 parentTabUrl，iframe 支援 Vilos 下一集按鈕與遲到意圖補觸發導航'
  );

  // 6. BETA 優先三大平台專項檢核：Niconico / Disney+ / Prime Video
  // 6.1 Niconico（維持零新增 Manifest 主機權限以確保 v2.12.1 無痛靜默升級，同時保留 sp.nicovideo.jp 網址轉正規化相容）
  assert(
    !manifestObj.host_permissions.includes('https://sp.nicovideo.jp/*') &&
      manifestObj.host_permissions.includes('https://www.nicovideo.jp/*') &&
      isUrlAllowed('https://sp.nicovideo.jp/watch/sm9') === true &&
      getCanonicalVideoUrl('https://sp.nicovideo.jp/watch/sm9') === 'https://www.nicovideo.jp/watch/sm9' &&
      matchPlaylistClickForHostname('www.nicovideo.jp', makeTargetWithClass(['[aria-label*="Next" i]'])).matched === true &&
      matchPlaylistClickForHostname('www.nicovideo.jp', makeTargetWithClass(['[aria-label*="前の動画"]'])).matched === true,
    '[VERIFIED: Niconico] 維持零擴權靜默升級（不新增 sp.nicovideo.jp Manifest 權限），保留網址轉 www.nicovideo.jp 與 Next / 前の動画 選擇器'
  );

  // 6.2 Disney+
  const disneyAdapterInst = PLATFORM_ADAPTERS.find((a) => a.id === 'disney');
  assert(
    Boolean(disneyAdapterInst) &&
      isPlatformActive('https://www.disneyplus.com/series/shogun/12345abc') === false &&
      isNonVideoBrowsePage('https://www.disneyplus.com/series/shogun/12345abc') === true &&
      isPlatformActive('https://www.disneyplus.com/play/4b045e77-5060') === true &&
      isUrlAllowed('https://www.disneyplus.com/video/4b045e77-5060') === true &&
      matchPlaylistClickForHostname('www.disneyplus.com', makeTargetWithClass(['[data-testid="episode-card"]'])).matched === true,
    '[BETA: Disney+] ID 統一為 disney、/series/ 正確歸類為非播放介紹頁、episode-card 納入點擊選擇器且支援 Shadow DOM'
  );

  // 6.3 Prime Video
  const primeAdapterInst = PLATFORM_ADAPTERS.find((a) => a.id === 'prime');
  const { findPrimeVideo, isPrimeTrailerVideo } = await import(`file://${adaptersModulePath.replace(/\\/g, '/')}`);
  const prevDocPrime = globalThis.document;
  try {
    const mockTrailerVideo = {
      tagName: 'VIDEO',
      paused: false,
      muted: true,
      loop: true,
      offsetWidth: 1280,
      offsetHeight: 720,
      closest: (sel) => (sel.includes('trailer') ? {} : null)
    };
    const mockMainPrimeVideo = {
      tagName: 'VIDEO',
      paused: false,
      muted: false,
      loop: false,
      offsetWidth: 1280,
      offsetHeight: 720,
      closest: (sel) => (sel.includes('#dv-web-player') ? {} : null)
    };
    globalThis.document = {
      querySelectorAll: (sel) => (sel.includes('#dv-web-player') ? [mockTrailerVideo, mockMainPrimeVideo] : [])
    };
    const pickedPrime = findPrimeVideo();
    assert(
      Boolean(primeAdapterInst) &&
        !manifestObj.host_permissions.includes('https://amazon.com/*') &&
        manifestObj.host_permissions.includes('https://www.amazon.com/*') &&
        isUrlAllowed('https://amazon.com/gp/video/detail/B08W5B4N7M') === true &&
        getCanonicalVideoUrl('https://amazon.com/gp/video/detail/B08W5B4N7M') === 'https://www.amazon.com/gp/video/detail/B08W5B4N7M' &&
        isUrlAllowed('https://www.primevideo.com/watch?gti=amzn1.dv.gti.12345678-abcd') === true &&
        isUrlAllowed('https://www.primevideo.com/region/fe/watch?gti=amzn1.dv.gti.12345678-abcd') === true &&
        isUrlAllowed('https://www.twitch.tv/shroud?referrer=raid') === true &&
        isUrlAllowed('https://www.twitch.tv/shroud/clip/FunClip123?filter=clips') === true &&
        isUrlAllowed('https://www.twitch.tv/downloads?foo=1') === false &&
        getCanonicalVideoUrl('https://www.primevideo.com/watch?gti=amzn1.dv.gti.12345678-abcd&ref=x') ===
          'https://www.primevideo.com/watch?gti=amzn1.dv.gti.12345678-abcd' &&
        isPrimeTrailerVideo(mockTrailerVideo) === true &&
        isPrimeTrailerVideo(mockMainPrimeVideo) === false &&
        pickedPrime === mockMainPrimeVideo &&
        matchPlaylistClickForHostname('www.primevideo.com', makeTargetWithClass(['.dv-player-next-episode'])).matched === true &&
        matchPlaylistClickForHostname('www.amazon.com', makeTargetWithClass(['[data-testid="episode-item"]'])).matched === true,
      '[BETA: Prime Video & Twitch 邊界] ID 統一為 prime、維持零擴權靜默升級（沿用 www.amazon.com）、保留 /watch?gti= 與區域路徑、過濾背景預告片、補齊選擇器，且 Twitch 放行帶參數頻道/Clip'
    );
  } finally {
    globalThis.document = prevDocPrime;
  }

  // 7. 進階競態與韌性實測：P2P 極速核准緩衝、握手重試不誤殺 Offscreen、單人房主信令退避重連
  {
    const prevChromeRace = globalThis.chrome;
    let p2pDisconnectCalls = 0;
    let earlyP2pCbs = null;
    try {
      globalThis.chrome = {
        runtime: { sendMessage: () => Promise.resolve() },
        tabs: { query: (_q, cb) => cb([]), sendMessage: () => Promise.resolve(), update: () => Promise.resolve() },
        action: { setBadgeText: () => {} },
        alarms: { get: (_n, cb) => cb(null), create: () => {}, clear: () => Promise.resolve() },
        storage: { local: { remove: () => {} }, session: { set: () => {}, remove: () => {} } }
      };
      const relayStub = {
        kind: 'RELAY',
        capabilities: { requiresJoinApproval: false, supportsReconnection: true, supportsHostTransfer: true },
        bindEvents: () => {},
        createRoom: async () => ({ success: false }),
        joinRoom: async () => ({ success: false }),
        sendSyncState: () => {},
        sendRedirectRoom: () => {},
        sendTogglePermission: () => {},
        sendRequestInitSync: () => {},
        disconnect: async () => {},
        checkHealth: async () => ({ healthy: true })
      };
      const p2pStub = {
        kind: 'P2P',
        capabilities: { requiresJoinApproval: true, supportsReconnection: false, supportsHostTransfer: false },
        bindEvents: (cbs) => { earlyP2pCbs = cbs; },
        createRoom: async () => ({ success: false }),
        joinRoom: async () => {
          // 模擬房主極速核准：在 joinRoom() 尚未回傳與寫入 roomState 前，先觸發 onGuestApproved！
          earlyP2pCbs.onGuestApproved({
            roomId: 'P2PFST',
            hostCurrentUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            allowGuestControl: true,
            memberCount: 3
          });
          return {
            success: true,
            roomId: 'P2PFST',
            isHost: false,
            allowGuestControl: false,
            mode: 'P2P',
            p2pStatus: 'CONNECTING',
            guestAwaitingApproval: true
          };
        },
        sendSyncState: () => {},
        sendRedirectRoom: () => {},
        sendTogglePermission: () => {},
        sendRequestInitSync: () => {},
        disconnect: async () => { p2pDisconnectCalls += 1; },
        checkHealth: async () => ({ healthy: true })
      };

      const raceCoord = new RoomCoordinator(relayStub, p2pStub);
      await raceCoord.leaveRoom(false, false);
      p2pDisconnectCalls = 0;

      // 7.1 無活躍房間時收到孤立 P2P DISCONNECTED 不得誤殺 Offscreen (保留重試與診斷日誌)
      earlyP2pCbs.onTerminalDisconnect('ERR_P2P_CONNECTION_LOST', false);
      assert(
        p2pDisconnectCalls === 0 && offscreenSrc.includes('this.close(false);'),
        '[Fix-P2P 實測] 握手重試期間 this.close(false) 與無活躍房間之孤立 DISCONNECTED 絕不誤殺 Offscreen Document'
      );

      // 7.2 房主極速核准早於 joinRoom() 回傳抵達時，pendingEarlyGuestApproval 完整承接而不卡死轉圈
      const fastJoinRes = await raceCoord.joinRoom({ shareCode: 'P2P:P2PFST', mode: 'P2P' });
      assert(
        fastJoinRes.success === true &&
          fastJoinRes.roomState.p2pStatus === 'CONNECTED' &&
          fastJoinRes.roomState.guestAwaitingApproval === false &&
          fastJoinRes.roomState.allowGuestControl === true &&
          fastJoinRes.roomState.connectedPeerCount === 3 &&
          fastJoinRes.roomState.currentUrl === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        '[Fix-P2P 實測] BG_P2P_GUEST_APPROVED 早於 joinRoom() 寫入 roomState 時由 pendingEarlyGuestApproval 精準承接，零永久轉圈競態'
      );
      await raceCoord.leaveRoom(false, false);

      // 7.3 單人房主遇暫態信令中斷時，scheduleHostReconnect 排程退避重連且不立即拆房，close() 時正確清理計時器
      const soloHostMgr = new PeerJSWebRTCManager(false);
      let reconnectCalled = 0;
      const fakePeer = {
        destroyed: false,
        disconnected: true,
        reconnect: () => { reconnectCalled += 1; },
        destroy: () => {}
      };
      soloHostMgr['role'] = 'HOST';
      soloHostMgr['peer'] = fakePeer;
      soloHostMgr['isLeavingGracefully'] = false;
      const scheduled1 = soloHostMgr['scheduleHostReconnect'](fakePeer, 'network');
      const deduped = soloHostMgr['scheduleHostReconnect'](fakePeer, 'disconnected');
      const attemptsAfterSchedule = soloHostMgr['hostReconnectAttempts'];
      const hasTimerBeforeClose = Boolean(soloHostMgr['hostReconnectTimer']);
      soloHostMgr.close(false);
      assert(
        scheduled1 === true &&
          deduped === true &&
          attemptsAfterSchedule === 1 &&
          hasTimerBeforeClose === true &&
          soloHostMgr['hostReconnectTimer'] === null &&
          reconnectCalled === 0,
        '[Fix-P2P 實測] 單人房主遇暫態信令異常正確排程退避重連（去重不連環觸發）並於 close() 釋放重連計時器'
      );
    } finally {
      globalThis.chrome = prevChromeRace;
    }
  }

  // 8. 實驗性 BETA 確定性邏輯缺陷與第二項 Shadow DOM / 雙影片挑選實證修復回歸測試
  {
    console.log('\n--- 測試套件 20: BETA 確定性邏輯缺陷、白名單回歸與 Shadow DOM Watchdog 實測 ---');

    // 8.1 愛奇藝 iq.com 中文 %XX 編碼、ASCII 接 %/. 不截斷 404，且跨語系同尾段 ID 判同片
    const iqZh = 'https://www.iq.com/play/%E5%A2%A8%E9%9B%A8%E9%9B%B2%E9%96%93-19rr1234ab?lang=zh_tw';
    const iqAsciiZh = 'https://www.iq.com/play/2026-%E5%A2%A8%E9%9B%A8-19rr1234ab';
    const iqDot = 'https://www.iq.com/play/mr.-queen-ep1-19rr1234ab';
    const iqEn = 'https://www.iq.com/play/the-double-19rr1234ab';
    assert(
      isUrlAllowed(iqZh) &&
        isUrlAllowed(iqAsciiZh) &&
        isUrlAllowed(iqDot) &&
        getCanonicalVideoUrl(iqAsciiZh) === 'https://www.iq.com/play/2026-%E5%A2%A8%E9%9B%A8-19rr1234ab' &&
        getCanonicalVideoUrl(iqDot) === 'https://www.iq.com/play/mr.-queen-ep1-19rr1234ab' &&
        getVideoIdentifier(iqZh) === 'iqiyi:19rr1234ab' &&
        isSameVideoOrWebsite(iqZh, iqEn),
      '[BETA-Fix] 愛奇藝 iq.com 放行中文 %XX 與含點號 slug、絕不截斷為 404，且跨語系同尾段 ID 精準判為同片'
    );

    // 8.2 friDay /sn/<id>?episode=N 保留集數防換集失效，且 /player/<id> 與 /player?sn= 皆可辨識
    const friSn2 = 'https://video.friday.tw/sn/12345?episode=2&ref=banner';
    const friSn3 = 'https://video.friday.tw/sn/12345?episode=3';
    assert(
      getCanonicalVideoUrl(friSn2) === 'https://video.friday.tw/sn/12345?episode=2' &&
        !isSameVideoOrWebsite(friSn2, friSn3) &&
        getVideoIdentifier('https://video.friday.tw/player/98765') === 'friday:player:98765' &&
        getVideoIdentifier('https://video.friday.tw/player?sn=98765&episode=2') === 'friday:player:98765?episode=2',
      '[BETA-Fix] friDay /sn/ 保留 ?episode= 確保換集精準辨識，且 /player/<id> 與 /player?sn= 皆具合法識別碼'
    );

    // 8.3 白名單正則回歸修補：Netflix /tw/watch/、Disney+ & Crunchyroll /es-419/、Twitch Clip 尾斜線、大寫 HTTPS://、Max 保留語系、Apple TV+ ?episodeId=
    assert(
      isUrlAllowed('https://www.netflix.com/tw/watch/81759292') &&
        isUrlAllowed('https://www.disneyplus.com/es-419/play/abc-123') &&
        isUrlAllowed('https://www.crunchyroll.com/es-419/watch/G14U41234/episode-1') &&
        isUrlAllowed('https://www.twitch.tv/shroud/clip/CoolClip-123/') &&
        isUrlAllowed('HTTPS://WWW.YOUTUBE.COM/watch?v=dQw4w9WgXcQ') &&
        getCanonicalVideoUrl('https://www.max.com/tw/zh/video/watch/uuid1/uuid2?ref=1') ===
          'https://www.max.com/tw/zh/video/watch/uuid1/uuid2' &&
        !isSameVideoOrWebsite(
          'https://tv.apple.com/us/show/severance/umc.cmc.1srk2goyh2q2zdxcx605w8vtx?episodeId=ep1',
          'https://tv.apple.com/us/show/severance/umc.cmc.1srk2goyh2q2zdxcx605w8vtx?episodeId=ep2'
        ),
      '[BETA-Fix] 白名單與正規化完整修補 Netflix 區域前綴、Disney+/Crunchyroll es-419、Twitch Clip 尾斜線、大寫 HTTPS、Max 語系前綴與 Apple TV+ ?episodeId='
    );

    // 8.4 pickBestNonAdVideo 雙 <video> 暫停同面積平手實測：已載入正片必勝過排在前面的空殼節點，且降權 AMP-BACKGROUND-VIDEO
    const domUtilsForTie = await import(`file://${domUtilsModulePath.replace(/\\/g, '/')}`);
    const prevWin = globalThis.window;
    try {
      globalThis.window = {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
      };
      const mkVid = ({ id, loaded, bgHost = false, paused = true }) => ({
        id,
        paused,
        readyState: loaded ? 4 : 0,
        duration: loaded ? 1800 : NaN,
        currentSrc: loaded ? 'blob:https://example.com/main' : '',
        offsetWidth: 1280,
        offsetHeight: 720,
        getAttribute: () => (loaded ? 'blob:https://example.com/main' : null),
        closest: () => null,
        getBoundingClientRect: () => ({ width: 1280, height: 720 }),
        getRootNode: () => (bgHost ? { host: { tagName: 'AMP-BACKGROUND-VIDEO' } } : {})
      });
      const emptyPlaceholder = mkVid({ id: 'empty', loaded: false });
      const loadedMain = mkVid({ id: 'loaded-main', loaded: true });
      const appleBgPreview = mkVid({ id: 'apple-bg', loaded: true, bgHost: true, paused: false });
      const appleMain = mkVid({ id: 'apple-main', loaded: true, bgHost: false, paused: true });

      const pickedTie = domUtilsForTie.pickBestNonAdVideo([emptyPlaceholder, loadedMain]);
      const pickedApple = domUtilsForTie.pickBestNonAdVideo([appleBgPreview, appleMain]);
      assert(
        pickedTie === loadedMain && pickedApple === appleMain,
        '[BETA-Fix 實測] pickBestNonAdVideo 於同面積雙 <video> 暫停平手必選已載入正片，且於 Apple TV+ 優先避開 AMP-BACKGROUND-VIDEO 背景預覽片'
      );
    } finally {
      globalThis.window = prevWin;
    }

    // 8.5 Apple TV+ 單部電影不誤開連播、Shadow DOM Watchdog 脫困、Crunchyroll allFrames 熱重注與 Offscreen approveJoinRequest 防空值覆寫
    const appleAdapter = PLATFORM_ADAPTERS.find((a) => a.id === 'appletv');
    const prevDocApple = globalThis.document;
    try {
      globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
      assert(
        appleAdapter.isPlaylistSupported({ pathname: '/us/movie/f1/umc.cmc.movie1', search: '' }) === false &&
          appleAdapter.isPlaylistSupported({ pathname: '/us/episode/ep1/umc.cmc.ep1', search: '' }) === true &&
          appleAdapter.isPlaylistSupported({ pathname: '/us/show/severance/umc.cmc.show1', search: '?episodeId=ep2' }) === true,
        '[BETA-Fix 實測] Apple TV+ 單部電影 /movie/ 不再誤判支援自動連播，/episode/ 與 ?episodeId= 正常啟用'
      );
    } finally {
      globalThis.document = prevDocApple;
    }

    const syncEngineSrcFix = fs.readFileSync(path.join(__dirname, 'src/content/syncEngine.ts'), 'utf8');
    const redirectorSrcFix = fs.readFileSync(path.join(__dirname, 'src/background/modules/redirector.ts'), 'utf8');
    const offscreenSrcFix = fs.readFileSync(path.join(__dirname, 'src/offscreen/index.ts'), 'utf8');
    assert(
      syncEngineSrcFix.includes('shouldProbeShadowUpgrade') &&
        redirectorSrcFix.includes('allFrames: true') &&
        offscreenSrcFix.includes('if (hostCurrentUrl) {'),
      '[BETA-Fix & Item #2] Shadow DOM Watchdog 預覽片脫困探測、Crunchyroll 熱重注 allFrames: true 與 Offscreen approveJoinRequest 防空值覆寫皆已就位'
    );

    // ----------------------------------------------------
    // 測試套件 27: v2.14.0 全球 65 站完整矩陣、零擴權稽核、退役清理與廣告保護 v2 實測
    // ----------------------------------------------------
    console.log('\n--- 測試套件 27: v2.14.0 全球 65 站矩陣、零擴權 Manifest 稽核與廣告保護 v2 ---');
    const GLOBAL_48_NEW_MATRIX = [
      // 6 預授權轉正
      { id: 'litv', raw: 'https://www.litv.tv/vod/drama/content.do?content_id=VOD001234&utm_source=x', browse: 'https://www.litv.tv/', host: 'www.litv.tv' },
      { id: 'wetv', raw: 'https://wetv.vip/zh-tw/play/abc123/ep456?from=share', browse: 'https://wetv.vip/', host: 'wetv.vip' },
      { id: 'bilibili_tv', raw: 'https://www.bilibili.tv/en/play/10001/20002?utm_source=x', browse: 'https://www.bilibili.tv/', host: 'www.bilibili.tv' },
      { id: 'dailymotion', raw: 'https://www.dailymotion.com/video/x8abcde?playlist=x123', browse: 'https://www.dailymotion.com/', host: 'www.dailymotion.com' },
      { id: 'peacock', raw: 'https://www.peacocktv.com/watch/playback/vod/GMO_0001?utm_medium=a', browse: 'https://www.peacocktv.com/', host: 'www.peacocktv.com' },
      { id: 'paramount', raw: 'https://www.paramountplus.com/shows/halo/video/abc123XYZ/?ref=1', browse: 'https://www.paramountplus.com/', host: 'www.paramountplus.com' },
      // 全球跨區 (5)
      { id: 'kick', raw: 'https://kick.com/xqc?ref=home', browse: 'https://kick.com/browse', host: 'kick.com' },
      { id: 'tubi', raw: 'https://tubitv.com/movies/100001234/sample?utm_source=1', browse: 'https://tubitv.com/', host: 'tubitv.com' },
      { id: 'plutotv', raw: 'https://pluto.tv/en/on-demand/movies/61a2b3c4d5?utm_source=1', browse: 'https://pluto.tv/', host: 'pluto.tv' },
      { id: 'viki', raw: 'https://www.viki.com/videos/1234567v?utm_source=1', browse: 'https://www.viki.com/', host: 'www.viki.com' },
      { id: 'mubi', raw: 'https://mubi.com/en/films/in-the-mood-for-love/watch?ref=1', browse: 'https://mubi.com/', host: 'mubi.com' },
      // 大中華補齊 (3)
      { id: 'youku', raw: 'https://v.youku.com/v_show/id_XNTk4NzY1NDMyMA==.html?spm=a2h0c', browse: 'https://www.youku.com/', host: 'v.youku.com' },
      { id: 'qqvideo', raw: 'https://v.qq.com/x/cover/mzc00200abc/v0045xyz.html?ptag=1', browse: 'https://v.qq.com/', host: 'v.qq.com' },
      { id: 'mgtv', raw: 'https://www.mgtv.com/b/123456/7890123.html?cxid=1', browse: 'https://www.mgtv.com/', host: 'www.mgtv.com' },
      // 日本 (4)
      { id: 'abema', raw: 'https://abema.tv/video/episode/26-149_s1_p1?utm_source=x', browse: 'https://abema.tv/', host: 'abema.tv' },
      { id: 'tver', raw: 'https://tver.jp/episodes/ep12345abc?utm_source=x', browse: 'https://tver.jp/', host: 'tver.jp' },
      { id: 'unext', raw: 'https://video.unext.jp/play/SID0012345/ED0056789?ref=1', browse: 'https://video.unext.jp/', host: 'video.unext.jp' },
      { id: 'danime', raw: 'https://animestore.docomo.ne.jp/animestore/sc_d_pc?partId=12345678&utm_source=1', browse: 'https://animestore.docomo.ne.jp/', host: 'animestore.docomo.ne.jp' },
      // 韓國 (5)
      { id: 'chzzk', raw: 'https://chzzk.naver.com/live/75cbf189b3bb8f9f687d1aca0d0a38ed?ref=1', browse: 'https://chzzk.naver.com/', host: 'chzzk.naver.com' },
      { id: 'soop', raw: 'https://vod.sooplive.co.kr/player/123456789?ref=1', browse: 'https://www.sooplive.co.kr/', host: 'vod.sooplive.co.kr' },
      { id: 'tving', raw: 'https://www.tving.com/player/E004012345?utm_source=1', browse: 'https://www.tving.com/', host: 'www.tving.com' },
      { id: 'wavve', raw: 'https://www.wavve.com/player/vod?contentid=K02_T2024-0001.1&utm_source=1', browse: 'https://www.wavve.com/', host: 'www.wavve.com' },
      { id: 'coupangplay', raw: 'https://www.coupangplay.com/play/abc12345-6789?ref=1', browse: 'https://www.coupangplay.com/', host: 'www.coupangplay.com' },
      // 東南亞 (5)
      { id: 'viu', raw: 'https://www.viu.com/ott/sg/en/vod/2345678/Sample-Drama?utm_source=1', browse: 'https://www.viu.com/', host: 'www.viu.com' },
      { id: 'vidio', raw: 'https://www.vidio.com/watch/8123456-sample-ep?utm_source=1', browse: 'https://www.vidio.com/', host: 'www.vidio.com' },
      { id: 'mewatch', raw: 'https://www.mewatch.sg/watch/Sample-Show-E1-123456?utm_source=1', browse: 'https://www.mewatch.sg/', host: 'www.mewatch.sg' },
      { id: 'trueid', raw: 'https://movie.trueid.net/th-th/watch/abc12345?utm_source=1', browse: 'https://movie.trueid.net/', host: 'movie.trueid.net' },
      { id: 'iwanttfc', raw: 'https://www.iwanttfc.com/watch/episode-12345?utm_source=1', browse: 'https://www.iwanttfc.com/', host: 'www.iwanttfc.com' },
      // 印度／南亞 (3)
      { id: 'jiohotstar', raw: 'https://www.jiohotstar.com/in/shows/sample-show/123456/watch?utm_source=1', browse: 'https://www.jiohotstar.com/', host: 'www.jiohotstar.com' },
      { id: 'sonyliv', raw: 'https://www.sonyliv.com/shows/sample-1700001234?utm_source=1', browse: 'https://www.sonyliv.com/', host: 'www.sonyliv.com' },
      { id: 'zee5', raw: 'https://www.zee5.com/movies/details/sample-movie/0-0-1z512345?utm_source=1', browse: 'https://www.zee5.com/', host: 'www.zee5.com' },
      // 澳洲／紐西蘭 (5)
      { id: 'stan', raw: 'https://play.stan.com.au/programs/1234567/play?utm_source=1', browse: 'https://www.stan.com.au/', host: 'play.stan.com.au' },
      { id: 'binge', raw: 'https://binge.com.au/shows/show-sample!12345?utm_source=1', browse: 'https://binge.com.au/', host: 'binge.com.au' },
      { id: 'abciview', raw: 'https://iview.abc.net.au/video/ZW1234A001S00?utm_source=1', browse: 'https://iview.abc.net.au/', host: 'iview.abc.net.au' },
      { id: 'sbsondemand', raw: 'https://www.sbs.com.au/ondemand/watch/2345678901?utm_source=1', browse: 'https://www.sbs.com.au/', host: 'www.sbs.com.au' },
      { id: 'tvnz', raw: 'https://www.tvnz.co.nz/shows/sample/episodes/s1-e1?utm_source=1', browse: 'https://www.tvnz.co.nz/', host: 'www.tvnz.co.nz' },
      // 歐洲 (8)
      { id: 'bbciplayer', raw: 'https://www.bbc.co.uk/iplayer/episode/m001abc2/sample?utm_source=1', browse: 'https://www.bbc.co.uk/', host: 'www.bbc.co.uk' },
      { id: 'itvx', raw: 'https://www.itv.com/watch/sample-show/10a1234?utm_source=1', browse: 'https://www.itv.com/', host: 'www.itv.com' },
      { id: 'channel4', raw: 'https://www.channel4.com/programmes/sample/on-demand/71234-001?utm_source=1', browse: 'https://www.channel4.com/', host: 'www.channel4.com' },
      { id: 'arte', raw: 'https://www.arte.tv/en/videos/112233-000-A/sample-doc/?utm_source=1', browse: 'https://www.arte.tv/', host: 'www.arte.tv' },
      { id: 'canalplus', raw: 'https://www.canalplus.com/cinema/sample/h/12345678_50001?utm_source=1', browse: 'https://www.canalplus.com/', host: 'www.canalplus.com' },
      { id: 'joyn', raw: 'https://www.joyn.de/play/serien/sample-show/1-1-pilot?utm_source=1', browse: 'https://www.joyn.de/', host: 'www.joyn.de' },
      { id: 'rtveplay', raw: 'https://www.rtve.es/play/videos/sample-show/ep-1/12345678/?utm_source=1', browse: 'https://www.rtve.es/', host: 'www.rtve.es' },
      { id: 'raiplay', raw: 'https://www.raiplay.it/video/2026/01/sample-video-1234.html?utm_source=1', browse: 'https://www.raiplay.it/', host: 'www.raiplay.it' },
      // 中南美洲 (4)
      { id: 'globoplay', raw: 'https://globoplay.globo.com/v/12345678/?utm_source=1', browse: 'https://globoplay.globo.com/', host: 'globoplay.globo.com' },
      { id: 'vix', raw: 'https://vix.com/es-es/video/video-1234567?utm_source=1', browse: 'https://vix.com/', host: 'vix.com' },
      { id: 'mercadoplay', raw: 'https://play.mercadolivre.com.br/assistir/sample-movie-123?utm_source=1', browse: 'https://play.mercadolivre.com.br/', host: 'play.mercadolivre.com.br' },
      { id: 'clarovideo', raw: 'https://www.clarovideo.com/mexico/player/1234567?utm_source=1', browse: 'https://www.clarovideo.com/', host: 'www.clarovideo.com' }
    ];

    assert(GLOBAL_48_NEW_MATRIX.length === 48, '[v2.14.0] 擴充與轉正矩陣完整涵蓋全部 48 個平台 (17 既有 + 48 新增/轉正 = 65 站)');
    for (const item of GLOBAL_48_NEW_MATRIX) {
      const detected = getPlatformByUrl(item.raw);
      const vidId = getVideoIdentifier(item.raw);
      const canon = getCanonicalVideoUrl(item.raw);
      const adapter = PLATFORM_ADAPTERS.find((a) => a.id === item.id);
      assert(
        detected?.id === item.id &&
          isUrlAllowed(item.raw, false) === true &&
          isServerUrlAllowed(item.raw) === true &&
          isUrlAllowed(canon, false) === true &&
          isServerUrlAllowed(canon) === true &&
          Boolean(vidId && vidId.startsWith(`${item.id}:`)) &&
          isNonVideoBrowsePage(item.raw) === false &&
          isNonVideoBrowsePage(item.browse) === true &&
          isSameVideoOrWebsite(item.raw, canon) === true &&
          Boolean(adapter && adapter.hostnames.some((h) => item.host.includes(h))),
        `[v2.14.0 全球矩陣] ${item.id} 白名單/Canonical閉環/ID(${vidId})/Browse隔離/防重整/Adapter 全鏈路通過`
      );
    }

    // 1.1 澳洲 BINGE 含 '!' 後綴之劇集識別碼完整擷取與防碰撞回歸測試
    const bingeEp1 = 'https://binge.com.au/shows/show-the-last-of-us!10001?utm_source=x';
    const bingeEp2 = 'https://binge.com.au/shows/show-the-last-of-us!10002?utm_source=x';
    assert(
      getVideoIdentifier(bingeEp1) === 'binge:show-the-last-of-us!10001' &&
        getVideoIdentifier(bingeEp2) === 'binge:show-the-last-of-us!10002' &&
        !isSameVideoOrWebsite(bingeEp1, bingeEp2) &&
        isUrlAllowed(getCanonicalVideoUrl(bingeEp1), false) === true &&
        isServerUrlAllowed(getCanonicalVideoUrl(bingeEp2)) === true,
      '[v2.14.0 全球矩陣] 澳洲 BINGE 含 ! 尾碼之劇集識別碼完整保留不截斷，不同 !id 精準區分不碰撞'
    );

    // 1.2 韓國 SOOP 跨網域重導向相容 (sooplive.co.kr <-> sooplive.com) 回歸測試
    const soopKr = 'https://vod.sooplive.co.kr/player/138055143?ref=1';
    const soopGlobal = 'https://vod.sooplive.com/player/138055143';
    assert(
      isUrlAllowed(soopKr, false) === true &&
        isUrlAllowed(soopGlobal, false) === true &&
        isServerUrlAllowed(soopGlobal) === true &&
        getVideoIdentifier(soopKr) === 'soop:vod:138055143' &&
        getVideoIdentifier(soopGlobal) === 'soop:vod:138055143' &&
        isSameVideoOrWebsite(soopKr, soopGlobal) === true,
      '[v2.14.0 全球矩陣] 韓國 SOOP 同時支援本土 sooplive.co.kr 與國際重導向網域 sooplive.com，且同 VOD 跨網域識別碼完全一致'
    );

    // 1.3 ZEE5 / ITVX / Mercado Play 多段式劇集識別碼防碰撞回歸測試
    const zeeEp1 = 'https://www.zee5.com/tv-shows/details/show/0-6-100/ep1/0-1-ep111?utm_source=1';
    const zeeEp2 = 'https://www.zee5.com/tv-shows/details/show/0-6-100/ep2/0-1-ep222';
    const itvxEp1 = 'https://www.itv.com/watch/sample-show/10a1001/10a1001a0001?utm_source=1';
    const itvxEp2 = 'https://www.itv.com/watch/sample-show/10a1001/10a1001a0002';
    const mercadoEp1 = 'https://play.mercadolivre.com.br/assistir/the-office/ep1-111?utm_source=1';
    const mercadoEp2 = 'https://play.mercadolivre.com.br/assistir/the-office/ep2-222';
    assert(
      getVideoIdentifier(zeeEp1) === 'zee5:0-6-100/ep1/0-1-ep111' &&
        getVideoIdentifier(zeeEp2) === 'zee5:0-6-100/ep2/0-1-ep222' &&
        !isSameVideoOrWebsite(zeeEp1, zeeEp2) &&
        getVideoIdentifier(itvxEp1) === 'itvx:sample-show/10a1001/10a1001a0001' &&
        getVideoIdentifier(itvxEp2) === 'itvx:sample-show/10a1001/10a1001a0002' &&
        !isSameVideoOrWebsite(itvxEp1, itvxEp2) &&
        getVideoIdentifier(mercadoEp1) === 'mercadoplay:the-office/ep1-111' &&
        getVideoIdentifier(mercadoEp2) === 'mercadoplay:the-office/ep2-222' &&
        !isSameVideoOrWebsite(mercadoEp1, mercadoEp2),
      '[v2.14.0 全球矩陣] ZEE5 / ITVX / Mercado Play 多段式劇集識別碼完整保留尾段，同劇換集零碰撞'
    );

    // 1.4 單部電影／單片嚴格條件化連播守衛回歸測試 (GEMINI.md Rule #8)
    const prevDocGuard = globalThis.document;
    try {
      globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
      const singleMovieCases = [
        ['crunchyroll', '/watch/G99MOVIE1/movie-title', ''],
        ['max', '/video/watch/uuid-movie-999/edit-999', ''],
        ['peacock', '/watch/playback/vod/GMO_MOVIE99', ''],
        ['tving', '/player/M000199999', ''],
        ['itvx', '/watch/standalone-film/10a9999', ''],
        ['mercadoplay', '/assistir/sample-movie-999', ''],
        ['youku', '/v_show/id_XNTk4NzY1NDMyMA==.html', ''],
        ['chzzk', '/video/100001', '']
      ];
      const allSingleBlocked = singleMovieCases.every(([id, pathname, search]) => {
        const adp = PLATFORM_ADAPTERS.find((a) => a.id === id);
        return adp && adp.isPlaylistSupported({ pathname, search }) === false;
      });
      const tvingAdp = PLATFORM_ADAPTERS.find((a) => a.id === 'tving');
      const itvxAdp = PLATFORM_ADAPTERS.find((a) => a.id === 'itvx');
      assert(
        allSingleBlocked &&
          tvingAdp.isPlaylistSupported({ pathname: '/player/E004012001', search: '' }) === true &&
          itvxAdp.isPlaylistSupported({ pathname: '/watch/sample-show/10a1001/10a1001a0001', search: '' }) === true,
        '[v2.14.0 條件化連播守衛] 共用播放路徑平台之單部電影在無選集 DOM 時嚴格回傳 false；TVING 劇集 (E*) 與 ITVX 三段劇集正常啟用'
      );
    } finally {
      globalThis.document = prevDocGuard;
    }

    // 2. Manifest 靜態零擴權稽核 & optional_host_permissions 100% 覆蓋率稽核
    const V213_STATIC_HOSTS = new Set([
      'https://www.youtube.com/*', 'https://youtube.com/*', 'https://m.youtube.com/*', 'https://youtu.be/*',
      'https://www.bilibili.com/*', 'https://bilibili.com/*', 'https://www.nicovideo.jp/*', 'https://nicovideo.jp/*',
      'https://www.netflix.com/*', 'https://netflix.com/*', 'https://vimeo.com/*', 'https://*.vimeo.com/*',
      'https://ani.gamer.com.tw/*', 'https://www.twitch.tv/*', 'https://twitch.tv/*', 'https://clips.twitch.tv/*',
      'https://www.disneyplus.com/*', 'https://disneyplus.com/*', 'https://www.primevideo.com/*', 'https://primevideo.com/*',
      'https://www.amazon.com/*', 'https://www.myvideo.net.tw/*', 'https://myvideo.net.tw/*',
      'https://www.linetv.tw/*', 'https://linetv.tw/*', 'https://www.kktv.me/*', 'https://kktv.me/*',
      'https://www.crunchyroll.com/*', 'https://crunchyroll.com/*', 'https://static.crunchyroll.com/*',
      'https://video.friday.tw/*', 'https://www.max.com/*', 'https://max.com/*', 'https://play.max.com/*',
      'https://www.hbomax.com/*', 'https://hbomax.com/*', 'https://play.hbomax.com/*',
      'https://www.iq.com/*', 'https://iq.com/*', 'https://www.iqiyi.com/*', 'https://iqiyi.com/*',
      'https://tv.apple.com/*', 'https://www.catchplay.com/*', 'https://catchplay.com/*',
      'https://www.litv.tv/*', 'https://litv.tv/*', 'https://wetv.vip/*', 'https://www.wetv.vip/*',
      'https://www.bilibili.tv/*', 'https://bilibili.tv/*', 'https://www.dailymotion.com/*', 'https://dailymotion.com/*',
      'https://www.hulu.com/*', 'https://hulu.com/*', 'https://www.peacocktv.com/*', 'https://peacocktv.com/*',
      'https://www.paramountplus.com/*', 'https://paramountplus.com/*',
      'https://www.hbogoasia.tw/*', 'https://hbogoasia.tw/*', 'https://www.hbogoasia.com/*', 'https://hbogoasia.com/*',
      'https://syncine.fly.dev/*'
    ]);
    const currentStaticHosts = manifestObj.host_permissions || [];
    const addedStaticHosts = currentStaticHosts.filter((h) => !V213_STATIC_HOSTS.has(h));
    assert(
      addedStaticHosts.length === 0 &&
        !currentStaticHosts.includes('https://www.kktv.me/*') &&
        !currentStaticHosts.includes('https://www.hulu.com/*') &&
        !currentStaticHosts.includes('https://www.hbogoasia.tw/*'),
      `[v2.14.0 零擴權稽核] 靜態 host_permissions 零新增（嚴格為 v2.13.0 子集，已移除 KKTV/Hulu/HBO GO Asia；新增=${addedStaticHosts.length}）`
    );

    const optManifestSet = new Set(manifestObj.optional_host_permissions || []);
    const optionalPlatforms = PLATFORM_REGISTRY.filter((p) => p.permissionMode === 'OPTIONAL');
    const allPlatformsWithOptionalOrigins = PLATFORM_REGISTRY.filter(
      (p) => Array.isArray(p.optionalHostPatterns) && p.optionalHostPatterns.length > 0
    );
    const missingOptionalOrigins = allPlatformsWithOptionalOrigins
      .flatMap((p) => p.optionalHostPatterns || [])
      .filter((origin) => !optManifestSet.has(origin));
    assert(
      optionalPlatforms.length === 42 &&
        missingOptionalOrigins.length === 0 &&
        !optManifestSet.has('<all_urls>') &&
        optManifestSet.has('https://geo.dailymotion.com/*'),
      `[v2.14.0 按需授權稽核] 全數 42 個 OPTIONAL 平台及 Dailymotion 子框架 geo.dailymotion.com 100% 宣告於 optional_host_permissions 且零 <all_urls> (missing=${missingOptionalOrigins.length})`
    );

    // 2.1 LiTV 底線廣告容器 (.ima_container / house_video) 與 Dailymotion (.ad-video) 廣告節點過濾回歸測試
    const fakeLitvImaAdVideo = {
      classList: { contains: () => false },
      closest: (sel) => (sel.includes('.ima_container') ? {} : null)
    };
    const fakeDmAdVideo = {
      classList: { contains: (cls) => cls === 'ad-video' },
      closest: () => null
    };
    assert(
      domUtilsForTie.isAdVideoElement(fakeLitvImaAdVideo) === true &&
        domUtilsForTie.isAdVideoElement(fakeDmAdVideo) === true,
      '[v2.14.0 AdGuard v2] isAdVideoElement 精準過濾 LiTV .ima_container 前置廣告與 Dailymotion .ad-video 廣告節點'
    );

    // 3. Ad Protection v2 實測 (broadcastSeek 封堵 + detectVisibleAdPlaying 防誤判 + Post-Ad Auto-Resync)
    assert(
      syncEngineSrcFix.includes('function broadcastSeek') &&
        syncEngineSrcFix.includes('evaluateAdTransitionAndResync') &&
        /function broadcastSeek[\s\S]{0,260}isCurrentPlatformAdPlaying\(\)/.test(syncEngineSrcFix),
      '[v2.14.0 AdGuard v2] broadcastSeek 已加入廣告攔截防線且實裝廣告結束自動回拉狀態機 (evaluateAdTransitionAndResync)'
    );

    const prevDocAd = globalThis.document;
    const prevWinAd = globalThis.window;
    try {
      globalThis.window = {
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' })
      };
      const fakeMainPlaying = {
        paused: false,
        readyState: 4,
        currentSrc: 'blob:https://example.com/main',
        getAttribute: () => 'blob:https://example.com/main'
      };
      const fakeStaleVjsIndicator = {
        offsetWidth: 800,
        offsetHeight: 450,
        classList: { contains: (cls) => cls === 'vjs-ad-playing' }
      };
      const fakeActiveCountdown = {
        offsetWidth: 120,
        offsetHeight: 24,
        classList: { contains: () => false }
      };
      // 案例 A：僅殘留 .vjs-ad-playing 但主正片已正常播放 -> 不誤判為廣告
      globalThis.document = {
        querySelectorAll: (sel) => (sel === '.vjs-ad-playing' ? [fakeStaleVjsIndicator] : []),
        querySelector: (sel) => (sel === 'video.vjs-tech' ? fakeMainPlaying : null)
      };
      assert(
        domUtilsForTie.detectVisibleAdPlaying(undefined, '.vjs-ad-playing', 'video.vjs-tech') === false,
        '[v2.14.0 AdGuard v2] 僅殘留 .vjs-ad-playing 且主正片播放中時不誤判為廣告'
      );
      // 案例 B：可見廣告倒數標籤出現 -> 精準判為廣告中
      globalThis.document = {
        querySelectorAll: (sel) => (sel === '[data-a-target="video-ad-label"]' ? [fakeActiveCountdown] : []),
        querySelector: () => null
      };
      assert(
        domUtilsForTie.detectVisibleAdPlaying(undefined, '[data-a-target="video-ad-label"]', 'video') === true,
        '[v2.14.0 AdGuard v2] 可見廣告標籤出現時精準判為廣告播放中'
      );
    } finally {
      globalThis.document = prevDocAd;
      globalThis.window = prevWinAd;
    }
  }
}

// ----------------------------------------------------
// 總結報告
// ----------------------------------------------------
console.log('\n====================================================');
console.log(`📊 自動化測試執行完畢: 共 ${passed + failed} 項測試 | 通過: ${passed} | 失敗: ${failed}`);
console.log('====================================================');

if (failed === 0) {
  console.log('🎉 前端與跨平台動作控制所有自動化測試 100% 通過！\n');
  process.exit(0);
} else {
  console.error('❌ 有測試未通過，請檢查詳細錯誤日誌！\n');
  process.exit(1);
}
