import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { nativeImage, safeStorage } from 'electron';
import { withTranslations, lookupLine } from './player-utils.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const longLyric = '风从河的那边来，一路穿过灯火与安静的月台';

function wave() {
  const rate = 16000, seconds = 30, size = rate * seconds * 2;
  const data = Buffer.alloc(44 + size);
  data.write('RIFF'); data.writeUInt32LE(size + 36, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(size, 40);
  for (let i = 0; i < size / 2; i++) data.writeInt16LE(Math.round(2048 * Math.sin(2 * Math.PI * 330 * i / rate)), 44 + 2 * i);
  return data;
}
function coverImage() {
  const side = 48, pixels = Buffer.alloc(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const dist = Math.hypot(x - 29, y - 17);
    const color = dist < 8 ? [192, 237, 157] : y > 31 + Math.sin(x * .11) * 5 ? [38, 72, 49] : [77, 117, 88];
    pixels.set([color[2], color[1], color[0], 255], (side * y + x) * 4);
  }
  return nativeImage.createFromBitmap(pixels,{width:side,height:side}).toPNG();
}
export async function fixture() {
  const audio = wave(), image = coverImage();
  const server = http.createServer((req, res) => {
    const img = req.url === '/cover';
    const data = img ? image : audio;
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const from = match ? Number(match[1]) : 0, to = match?.[2] ? Math.min(+match[2], data.length - 1) : data.length - 1;
    const headers = { 'Content-Type': img ? 'image/png' : 'audio/wav', 'Content-Length': to - from + 1,
      'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy':'cross-origin' };
    if (match) headers['Content-Range'] = 'bytes ' + from + '-' + to + '/' + data.length;
    res.writeHead(match ? 206 : 200, headers);
    res.end(data.subarray(from, to+1));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const tracks = ['月台来信', '沿河散步', '晚风电台'].map((title, i) =>
    ({ mid:'DEMO00' + i, title, artist:'像素乐队', album:'合成测试专辑', duration:30, cover:origin + '/cover' }));
  let loggedIn = true;
  return { async call(action, arg) {
    switch (action) {
      case 'status': return {loggedIn,verified:loggedIn,nickname:loggedIn?'测试听众':'',vip:false};
      case 'logout': loggedIn=false; return {loggedIn};
      case 'qr': return {image:'data:image/png;base64,'+image.toString('base64')};
      case 'poll': return {state:'waiting'};
      case 'search': case 'recommend': case 'tracks': return tracks;
      case 'playlists': return [{id:'12345',name:'测试歌单',count:3,cover:origin+'/cover'}];
      case 'stream': return {url:origin+'/music/'+arg.mid,quality:'wav',qualityLabel:'测试音频'};
      case 'lyric': return {lrc:arg.mid === 'DEMO001' ? '' : `[00:00.00]月光穿过车窗\n[00:05.00]${longLyric}\n[00:18.00]再听一遍`,trans:''};
      case 'cover': return {cover:origin+'/cover'};
      default: throw new Error('unsupported fixture action');
    }
  }, close() { server.closeAllConnections(); server.close(); } };
}

export async function run(mode, { win, music, errors, root }) {
  const js = source => win.webContents.executeJavaScript(source, true);
  const output = path.join(root, 'checks');
  fs.mkdirSync(output,{recursive:true});
  win.webContents.setAudioMuted(true);
  const checks = [];
  const check = async (name, verify) => {
    try { const ok = Boolean(await verify()); checks.push({ name, ok }); return ok; }
    catch { checks.push({name,ok:false}); return false; }
  };
  if (mode === '--selftest' || mode === '--smoke') {
    await check('Windows 本机加密往返', () => safeStorage.isEncryptionAvailable() && safeStorage.decryptString(safeStorage.encryptString('ECHO')) === 'ECHO');
    await check('未登录的账号状态', async () => !(await music.call('status')).loggedIn);
    await check('未登录的搜索会提示扫码', async () => {try {await music.call('search',{keywords:'晴天'});} catch(e){return e.code==='LOGIN_REQUIRED';}});
    await check('歌词时间戳、QRC 和翻译', () => {
      const lines=withTranslations('[2000,1000]测(0,220)试(220,500)','[00:02.20]译文');
      return lines.length===1 && lines[0].translation==='译文' && lookupLine(lines,2)===0;
    });
    const {liveCheck} = await import('./live-check.mjs');
    const live = await liveCheck(music,mode === '--smoke', async url => {
      if (!/^http:\/\/127\.0\.0\.1:\d+\/audio\/[\w-]+$/.test(url)) return false;
      return js(`new Promise(resolve => {
        const player = new Audio(); player.muted=true; player.preload='auto';
        const finish = value => {clearTimeout(timer); player.ontimeupdate=null; player.onerror=null; player.pause(); player.removeAttribute('src'); player.load(); resolve(value)};
        const timer=setTimeout(()=>finish(false),18000);
        player.ontimeupdate=()=>{if(player.currentTime>.08) finish(true)};
        player.onerror=()=>finish(false); player.src=${JSON.stringify(url)}; player.play().catch(()=>finish(false));
      })`);
    });
    return {ok:checks.every(x=>x.ok) && live.ok,checks:[...checks,...live.checks],needsAccount:live.needsAccount};
  }
  win.showInactive();
  const click = selector => js('document.querySelector('+JSON.stringify(selector)+').click()');
  const inspect = expr => js('Boolean('+expr+')');
  async function until(expr, timeout=4500) {
    const stop = Date.now()+timeout;
    while(Date.now()<stop) { if(await inspect(expr)) return true; await delay(85); }
    return false;
  }
  async function shot(name) {
    await delay(140);
    const image=await win.webContents.capturePage();
    fs.writeFileSync(path.join(output,name+'.png'),image.toPNG());
  }
  const layout = (w,h) => inspect(`innerWidth===${w} && innerHeight===${h} && document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight && document.querySelector('.transport').getBoundingClientRect().bottom<=innerHeight+1`);
  await until("document.querySelector('#artist').textContent.includes('搜索')");
  async function sizes(name) {
    const measured = await js("({viewport:[innerWidth,innerHeight],dpi:devicePixelRatio,document:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],controlsBottom:document.querySelector('.transport').getBoundingClientRect().bottom})");
    return {name, content:win.getContentSize(),bounds:win.getBounds(),...measured};
  }
  const measurements=[await sizes('mini')];
  await check('迷你窗口 320 × 176',()=>layout(320,176));
  await shot('mini-empty');
  await click('#expand'); await until("document.body.classList.contains('expanded')");
  measurements.push(await sizes('expanded'));
  await check('展开窗口 380 × 590',()=>layout(380,590));
  await shot('expanded-empty');
  if (mode === '--uitest') {
    await js("document.getElementById('query').value='测试';document.getElementById('searchForm').requestSubmit()");
    const found = await check('搜索结果',()=>until("document.querySelectorAll('#searchResults .row').length===3"));
    if (found) {
      await click('#searchResults .row');
      await check('音频解码、时间推进和队列',()=>until("document.getElementById('audio').currentTime>0.12 && document.querySelectorAll('#queueList .row').length===3"));
      await check('封面显示',()=>until("!document.getElementById('cover').hidden && document.getElementById('cover').naturalWidth>0"));
      await check('按时间显示歌词',()=>until("document.getElementById('lyricNow').textContent==='月光穿过车窗'"));
      await shot('expanded-playing');
      await click('#fav');
      await check('本地收藏',()=>until("document.getElementById('fav').getAttribute('aria-pressed')==='true'"));
      await click('#play'); await check('暂停',()=>until("document.getElementById('audio').paused"));
      await js("const seek=document.getElementById('seek');seek.value=400;seek.dispatchEvent(new Event('input'));seek.dispatchEvent(new Event('change'));");
      await check('进度跳转',()=>until("Math.abs(document.getElementById('audio').currentTime-12)<1"));
      await click('#mode'); await check('播放模式切换',()=>inspect("document.getElementById('mode').title.includes('循环')"));
      await click('#tabLists'); await check('歌单列表',()=>until("document.getElementById('playlistList').textContent.includes('测试歌单')"));
      await js("[...document.querySelectorAll('#playlistList .row')].find(e=>e.textContent.includes('测试歌单')).click()");
      await check('歌单曲目',()=>until("document.querySelectorAll('#playlistTracks .row').length===3"));
      await shot('playlist');
      await click('#tabDiscover'); await check('推荐分类',()=>until("document.querySelectorAll('#discoverResults .row').length===3"));
      await shot('discover');
    }
    await click('#skinOpen'); await check('20 套内置皮肤与自定义颜色',()=>until("document.querySelectorAll('#skinGrid button').length===20 && document.querySelectorAll('#diyColors input').length===6"));
    await shot('skins'); await click('#skinClose');
    await click('#accountOpen'); await check('账号界面',()=>until("document.getElementById('accountDialog').open && document.getElementById('accountState').textContent.includes('已登录')"));
    await shot('account-fixture'); await click('#accountClose');
    await click('#expand'); await until("!document.body.classList.contains('expanded')");
    if (found) {
      const visibleText = (id, words) => until(`document.getElementById(${JSON.stringify(id)}).getClientRects().length > 0 && document.getElementById(${JSON.stringify(id)}).textContent === ${JSON.stringify(words)}`);
      const lineX = () => js("new DOMMatrixReadOnly(getComputedStyle(document.getElementById('miniLyric')).transform).m41");
      await check('迷你窗口随进度显示当前歌词', () => visibleText('miniLyric', longLyric));
      if (!await js("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
        await until("innerWidth===320 && innerHeight===176");
        await js("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))");
        await js("const bar=document.getElementById('seek');bar.value=250;bar.dispatchEvent(new Event('change'))");
        await until("!document.getElementById('audio').seeking && Math.abs(document.getElementById('audio').currentTime-7.5)<.1");
        const beforePlay = await lineX();
        await click('#play');
        await check('播放中长句向左滚动', async () => {
          await delay(700);
          return await lineX() < beforePlay - 1;
        });
        await click('#play');
        await until("document.getElementById('audio').paused");
        const pausedX = await lineX();
        await delay(350);
        await check('暂停时歌词停在原处', async () => Math.abs(await lineX() - pausedX) < 1);
      }
      await shot('mini-track');
      await js("document.getElementById('seek').value=700;document.getElementById('seek').dispatchEvent(new Event('change'))");
      await check('拖动进度后切换为短句', () => visibleText('miniLyric', '再听一遍'));
      await click('#expand');
      await check('展开后标题恢复为歌名', () => visibleText('songTitle', '月台来信'));
      await click('#expand');
      await until("!document.body.classList.contains('expanded')");
    }
    await win.webContents.reload();
    await check('重开后恢复队列与收藏',()=>until("document.querySelectorAll('#queueList .row').length===3 && document.querySelector('#fav').getAttribute('aria-pressed')==='true'"));
    if (found) {
      await click('#next');
      await check('无歌词时迷你窗口显示歌名', async () => {
        if (!await until("document.getElementById('audio').currentTime > .12 && !document.getElementById('audio').paused")) return false;
        return until("document.getElementById('songTitle').getClientRects().length > 0 && document.getElementById('songTitle').textContent === '沿河散步' && document.getElementById('miniLyric').getClientRects().length === 0");
      });
    }
  }
  await check('界面运行无控制台错误',()=>errors.length===0);
  return {ok:checks.every(x=>x.ok), type:'isolated-fixture', measurements, checks};
}
