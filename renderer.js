import {Playback,readStore,writeStore,modes,modeNames} from './playback.mjs';
import {colorKeys,themes,lookupLine,timeLabel,snapshot,validTrack} from './player-utils.mjs';

const $ = id => document.getElementById(id);
const api = (action,arg={}) => window.player.call(action,arg);
const win = (command,value) => api('window',{command,value});
const savedPrefs=readStore('qqp.prefs.v1',{});
const prefs=savedPrefs && typeof savedPrefs==='object' && !Array.isArray(savedPrefs) ? savedPrefs : {};
const savePrefs = () => writeStore('qqp.prefs.v1',prefs);
const savedFavorites=readStore('qqp.favorites.v1',[]);
const favorites=new Map((Array.isArray(savedFavorites)?savedFavorites:[]).filter(validTrack).map(s=>[s.mid,s]));
const audio = $('audio');
const browser = {tab:'search', results:[], lists:[], list:null, tracks:[], type:1, recommendations:[], cache:new Map()};
let account = {loggedIn:false}, expanded=false, pinned=false, qrRequest=0, listRequest=0, searchRequest=0, recommendRequest=0;
let marquee, observedCover='';
let lastLyrics=null;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let miniLyricOverflow = 0;
let miniLyricFrame = 0;
let accountRequest=0, playlistsRequest=0, qrTimer, statusTimer, statusMessage='', dragging=false, lastLine=-2;
let analyser, context, frame=0, lastSpectrum=0, bins;
const player = new Playback(audio,api,{
  track:renderTrack, tick:renderProgress, transport:renderTransport, notice, artwork:showArt,
  login:()=>openAccount(true), empty:()=>browser.results.length ? player.replace(browser.results) : notice('先搜索一首歌，或打开你的歌单')
},prefs);

function text(id,value) { const el=$(id), next=String(value ?? ''); if(el.textContent===next) return; el.textContent=next; if(id==='status') refreshMarquee(); }
function buttonState(id, active) {$(id).classList.toggle('active',active); $(id).setAttribute('aria-pressed',String(active));}
function hint(id,value) {$(id).title=value; $(id).setAttribute('aria-label',value);}
function refreshMarquee() {
  const el=$('status'); marquee?.cancel(); el.style.maxWidth='none'; el.style.overflow='visible';
  const overflow=el.offsetWidth-el.parentElement.clientWidth;
  if(overflow>2 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    marquee=el.animate([{transform:'translateX(0)',offset:0},{transform:'translateX(0)',offset:.13},
      {transform:'translateX(-'+overflow+'px)',offset:.82},{transform:'translateX(-'+overflow+'px)',offset:1}],
      {duration:Math.max(4500,overflow*50),direction:'alternate',iterations:Infinity});
  }
}
function notice(message) {
  statusMessage=message; text('status',message);
  const box=$('toast'); if (box) { box.textContent=message; box.hidden=false; }
  clearTimeout(statusTimer);
  statusTimer=setTimeout(()=>{statusMessage=''; if (box) box.hidden=true; renderStatus();},3200);
}
function renderStatus() {
  const song=player.current;
  text('status',statusMessage || (expanded && player.lines[lookupLine(player.lines,player.position)]?.words) ||
    (song ? [song.title,song.artist].filter(Boolean).join(' · ') : account.loggedIn ? '已登录 · 搜索歌曲开始播放' : '登录后开始播放'));
}
function message(error,fallback) {
  const msg=String(error?.message || '');
  return msg && msg.length<=90 && !/https?:|Error invoking|at\s+\w+\s*\(/i.test(msg) ? msg : fallback;
}
function artwork(img,url) {
  if (!url) { img.hidden=true; img.removeAttribute('src'); return; }
  img.onerror=()=>{img.hidden=true;}; img.onload=()=>{img.hidden=false;};
  if (img.getAttribute('src')!==url) { img.hidden=true; img.src=url; }
}
function showArt() {
  const song=player.current;
  const cover=$('cover'), url=song?.cover || '';
  cover.crossOrigin='anonymous';
  if(observedCover!==url) {observedCover=url; document.body.style.removeProperty('--accent');}
  artwork(cover,url);
  if(url) cover.onload=()=>{
    cover.hidden=false;
    try {
      const canvas=document.createElement('canvas');canvas.width=canvas.height=8;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(cover,0,0,8,8);
      const bytes=ctx.getImageData(0,0,8,8).data;let r=0,g=0,b=0;
      for(let i=0;i<bytes.length;i+=4){r+=bytes[i];g+=bytes[i+1];b+=bytes[i+2];}
      const base=document.documentElement.style.getPropertyValue('--accent');
      document.body.style.setProperty('--accent','color-mix(in srgb, '+base+' 87%, rgb('+[r,g,b].map(v=>Math.round(v/64)).join(' ')+'))');
    } catch {}
  };
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata=song ? new MediaMetadata({title:song.title,artist:song.artist,album:song.album,
        artwork:song.cover ? [{src:song.cover}] : []}) : null;
    } catch {}
  }
}
function renderTrack() {
  const song=player.current;
  text('songTitle',song?.title || 'QQ 音乐'); text('artist',song?.artist || (account.loggedIn ? '点右上角放大镜搜索歌曲' : '登录后开始播放'));
  $('title').title=song?.title || ''; $('artist').title=song?.artist || ''; text('album',song?.album);
  showArt(); lastLine=-2; renderTransport(); renderProgress(); drawQueue(); markRows();
}
function renderTransport() {
  const screenState=$('screenState'); if(screenState) screenState.textContent=player.loading?'正在加载':!audio.paused?'正在播放':player.current?'已暂停':'待机';
  const active=player.wanted && (!audio.paused || player.loading);
  $('play').classList.toggle('playing',active); $('play').setAttribute('aria-pressed',String(active)); hint('play',active?'暂停':'播放');
  buttonState('fav',!!player.current && favorites.has(player.current.mid));
  hint('fav',favorites.has(player.current?.mid)?'取消收藏':'收藏');
  hint('mode',modeNames[player.mode]); $('mode').dataset.mode=player.mode; $('mode').setAttribute('aria-label',modeNames[player.mode]);
  const audible = !audio.muted && audio.volume > 0;
  buttonState('mute',!audible); hint('mute',audible ? '静音' : '取消静音'); $('volume').value=audio.muted?0:audio.volume;
  text('quality',player.quality || (player.loading ? '连接中' : '')); $('quality').hidden=!$('quality').textContent;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState=player.current ? (active?'playing':'paused') : 'none';
  if (active && !audio.paused && analyser && !frame) frame=requestAnimationFrame(drawSpectrum);
  if (!active && frame) {cancelAnimationFrame(frame);frame=0;}
  positionMiniLyric();
  renderStatus();
}
function positionMiniLyric() {
  cancelAnimationFrame(miniLyricFrame);
  miniLyricFrame = 0;
  const el = $('miniLyric');
  const line = player.lines[lastLine];
  if (!line || !miniLyricOverflow) {
    el.style.removeProperty('transform');
    return;
  }

  // Keep the first and last words briefly in view, fitting the pan between lyric cues.
  const naturalDuration = 1 + miniLyricOverflow / 45;
  const end = player.lines[lastLine + 1]?.at ?? player.duration;
  const duration = end > line.at ? Math.min(end - line.at, naturalDuration) : naturalDuration;
  const hold = Math.min(0.5, duration * 0.15);
  const fraction = (player.position - line.at - hold) / (duration - 2 * hold);
  const progress = Math.max(0, Math.min(1, fraction));
  el.style.transform = 'translateX(' + (-miniLyricOverflow * progress) + 'px)';
  if (!audio.paused && !audio.ended && progress < 1) {
    miniLyricFrame = requestAnimationFrame(positionMiniLyric);
  }
}
function measureMiniLyric() {
  const el = $('miniLyric');
  miniLyricOverflow = el.hidden || reducedMotion.matches ? 0 : Math.max(0, el.offsetWidth - $('title').clientWidth);
  positionMiniLyric();
}
function showMiniLyric() {
  const words = expanded ? '' : player.lines[lastLine]?.words || '';
  const el = $('miniLyric');
  el.hidden = !words;
  $('songTitle').hidden = Boolean(words);
  text('miniLyric', words);
  el.title = words;
  measureMiniLyric();
}
function renderProgress() {
  if (!dragging) {
    $('seek').value=player.duration ? Math.round(1000*player.position/player.duration) : 0;
    text('elapsed',timeLabel(player.position));
  }
  text('total',timeLabel(player.duration));
  const index=lookupLine(player.lines,player.position);
  if (lastLine!==index || lastLyrics!==player.lines) {
    lastLine=index; lastLyrics=player.lines;
    text('lyricPrev',player.lines[index-1]?.words);
    text('lyricNow',player.lines[index]?.words || (player.lines.length?'♪':'♪ 让音乐开始'));
    text('lyricNext',player.lines[index+1]?.words);
    text('lyricTrans',player.lines[index]?.translation); $('lyricTrans').hidden=!player.lines[index]?.translation;
    showMiniLyric();
  } else {
    positionMiniLyric();
  }
  renderStatus();
}
function initSpectrum() {
  try {
    if (!context) {
      context=new AudioContext();
      const input=context.createMediaElementSource(audio);
      analyser=context.createAnalyser(); analyser.fftSize=512; analyser.smoothingTimeConstant=.78;
      input.connect(analyser); analyser.connect(context.destination); bins=new Uint8Array(analyser.frequencyBinCount);
    }
    if (context.state==='suspended') void context.resume().catch(()=>{});
  } catch {}
}
function drawSpectrum(now) {
  if (audio.paused || !analyser) {frame=0; return;}
  frame=requestAnimationFrame(drawSpectrum);
  if (now-lastSpectrum<32) return;
  lastSpectrum=now; analyser.getByteFrequencyData(bins);
  const canvas=$('spectrum'), ctx=canvas.getContext('2d');
  const w=canvas.width,h=canvas.height, step=w/32;
  ctx.clearRect(0,0,w,h); ctx.fillStyle=getComputedStyle(canvas.closest('.screen')).color;
  for(let i=0;i<32;i++){
    const lo=Math.floor(256**(i/32))-1, hi=Math.max(lo+1,Math.floor(256**((i+1)/32))-1);
    let peak=0; for(let k=lo;k<hi;k++) peak=Math.max(peak,bins[k] || 0);
    const height=Math.round(peak*h/255); ctx.fillRect(Math.floor(i*step),h-height,Math.max(1,Math.floor(step)-1),height);
  }
}
function setVolume(value) {
  audio.volume=Math.min(1,Math.max(0,Number(value)||0)); audio.muted=false;
  prefs.volume=audio.volume; prefs.muted=false; savePrefs(); renderTransport();
}
function toggleMute() {audio.muted=!audio.muted; prefs.muted=audio.muted; savePrefs(); renderTransport();}
function favorite() {
  const song=player.current; if(!song) return notice('播放一首歌后即可收藏');
  if(favorites.has(song.mid)) { favorites.delete(song.mid); notice('已取消收藏'); }
  else {favorites.set(song.mid,{...song}); notice('已收藏 · '+song.title);}
  writeStore('qqp.favorites.v1',[...favorites.values()].map(snapshot));
  if(browser.list?.id==='local') showLocalTracks();
  drawPlaylists(); renderTransport();
}
function changeMode() {
  player.mode=modes[(modes.indexOf(player.mode)+1)%modes.length];
  prefs.mode=player.mode; savePrefs(); renderTransport(); notice(modeNames[player.mode]);
}

function cell(className,value) {
  const element=document.createElement('span'); element.className=className; element.textContent=value ?? ''; return element;
}
function placeholder(container,description) {
  const p=document.createElement('p'); p.className='empty'; p.textContent=description; container.replaceChildren(p);
}
function drawRows(container,songs,isQueue=false) {
  if(!songs.length) return placeholder(container,isQueue?'队列为空':'暂无曲目');
  const fragment=document.createDocumentFragment();
  songs.forEach((song,index)=>{
    const row=document.createElement('div'); row.className='row'; row.tabIndex=0; row.setAttribute('role','group'); row.dataset.mid=song.mid;
    row._play=()=>{initSpectrum(); if (isQueue) player.select(index); else player.replace(songs,index);};
    const title=cell('row-title',song.title); title.title=song.title || '';
    const artist=cell('row-artist',song.artist); artist.title=song.artist || '';
    const time=cell('row-time',timeLabel(song.duration)); time.dataset.time=time.textContent;
    const action=document.createElement('button'); action.type='button'; action.className='row-action'; action.textContent=isQueue?'×':'+';
    action.title=isQueue?'从队列移除':'加入队列'; action.setAttribute('aria-label',action.title+' '+(song.title || ''));
    action.onclick=e=>{e.stopPropagation(); if(isQueue) player.remove(index); else player.append([song]);};
    row.onclick=()=>row._play(); row.onkeydown=e=>{if (e.target===row && (e.key==='Enter' || e.key===' ')){e.preventDefault();e.stopPropagation();row._play();}};
    if(isQueue) row.dataset.index=index;
    row.append(cell('row-num',index+1),title,artist,time,action); fragment.append(row);
  });
  container.replaceChildren(fragment); markRows(container);
}
function markRows(scope=document) {
  for(const row of scope.querySelectorAll('.row[data-mid]')) {
    const active=row.hasAttribute('data-index') ? Number(row.dataset.index)===player.index : row.dataset.mid===player.current?.mid;
    row.classList.toggle('active',active); const unavailable=player.unavailable.has(row.dataset.mid);
    row.classList.toggle('unavailable',unavailable); const t=row.querySelector('.row-time'); if(t) t.textContent=unavailable?'N/A':t.dataset.time;
  }
}
function drawQueue() {
  text('queueCount',String(player.queue.length)); drawRows($('queueList'),player.queue,true);
  if(expanded && !$('queueList').hidden) $('queueList').querySelector('.active')?.scrollIntoView({block:'nearest'});
}
function showListDetail(active) {
  $('playlistDetail').hidden=!active; $('playlistList').hidden=active;
}
function drawPlaylists() {
  const items=[{id:'local',name:'我的收藏',count:favorites.size},...browser.lists];
  const fragment=document.createDocumentFragment();
  for(const entry of items) {
    const b=document.createElement('button'); b.className='row playlist-row'; b.type='button';
    const icon=cell('row-num',entry.id==='local'?'♥':'♫');
    if(entry.cover) {const img=document.createElement('img');img.width=20;img.height=20;img.alt='';img.loading='lazy';artwork(img,entry.cover);icon.replaceChildren(img);}
    b.append(icon,cell('row-title',entry.name),cell('row-artist',entry.id==='local'?'本地收藏':''),cell('row-time',String(entry.count ?? '')));
    b.onclick=()=>openPlaylist(entry); fragment.append(b);
  }
  $('playlistList').replaceChildren(fragment);
}
function showLocalTracks() {
  browser.tracks=[...favorites.values()]; text('playlistTitle','我的收藏 · '+browser.tracks.length);
  drawRows($('playlistTracks'),browser.tracks);
}
async function openPlaylist(entry) {
  const seq=++listRequest; browser.list=entry; browser.tracks=[]; showListDetail(true); text('playlistTitle',entry.name);
  if(entry.id==='local') return showLocalTracks();
  placeholder($('playlistTracks'),'正在加载曲目…');
  try {
    const songs=await api('tracks',{id:entry.id}); if(seq!==listRequest) return;
    browser.tracks=songs.filter(validTrack); text('playlistTitle',entry.name+' · '+browser.tracks.length); drawRows($('playlistTracks'),browser.tracks);
  } catch(e) {if(seq===listRequest && !handleExpired(e)) placeholder($('playlistTracks'),message(e,'歌单加载失败'));}
}
async function getPlaylists() {
  drawPlaylists(); if(!account.loggedIn) return;
  const seq=++playlistsRequest;
  try {const lists=await api('playlists'); if(seq===playlistsRequest) {browser.lists=lists||[]; drawPlaylists();}}
  catch(e) {if(seq===playlistsRequest && !handleExpired(e)) notice(message(e,'歌单暂时不可用'));}
}
async function recommend(type) {
  browser.type=type; const seq=++recommendRequest;
  for(const b of $('discoverTypes').querySelectorAll('[data-type]')) b.classList.toggle('active',Number(b.dataset.type)===type);
  const cache=browser.cache.get(type);
  if(cache && Date.now()-cache.time<300000) return drawRows($('discoverResults'),cache.songs);
  placeholder($('discoverResults'),'正在加载推荐…');
  try {const songs=(await api('recommend',{type})).filter(validTrack); if(seq!==recommendRequest) return;
    browser.cache.set(type,{time:Date.now(),songs}); drawRows($('discoverResults'),songs);
  } catch(e) {if(seq===recommendRequest && !handleExpired(e)) placeholder($('discoverResults'),message(e,'暂时无法获取推荐'));}
}
function setTab(tab) {
  browser.tab=tab;
  for (const [value,label] of [['search','Search'],['lists','Lists'],['discover','Discover']]){
    $(value+'Pane').hidden=tab!==value; const b=$('tab'+label); buttonState('tab'+label,tab===value); b.setAttribute('aria-selected',String(tab===value));
  }
  if(tab==='lists') void getPlaylists();
  if(tab==='discover') void recommend(browser.type);
}
async function search(e) {
  e?.preventDefault(); const query=$('query').value.trim();
  if(!query) {notice('请输入歌名或歌手');$('query').focus();return;}
  if(!account.loggedIn) {void openAccount();return;}
  if($('searchBtn').disabled) return;
  const seq=++searchRequest; $('searchBtn').disabled=true; browser.results=[]; placeholder($('searchResults'),'正在搜索…');
  try {
    const songs=await api('search',{keywords:query,page:1,limit:50});
    if(seq!==searchRequest) return;
    browser.results=songs.filter(validTrack);
    if(browser.results.length) drawRows($('searchResults'),browser.results); else placeholder($('searchResults'),'没有找到相关歌曲');
  } catch(e) {if(seq===searchRequest && !handleExpired(e)) {placeholder($('searchResults'),message(e,'搜索失败')); notice(message(e,'搜索失败'));}}
  finally {if(seq===searchRequest) $('searchBtn').disabled=false;}
}

function displayExpanded(value) {
  expanded = value;
  document.body.classList.toggle('expanded', value);
  buttonState('expand', value);
  hint('expand', value ? '收起' : '展开');
  showMiniLyric();
  renderStatus();
}
async function setExpanded(value) {
  await win('expand', value);
  displayExpanded(value);
}
async function searchOpen() {
  await setExpanded(true); applyFold('toggleBrowse','browserContent',true); prefs.browseOpen=true; savePrefs();
  setTab('search'); if(!account.loggedIn) return openAccount();
  $('query').focus();
}
function clearAccountViews() {
  playlistsRequest++; searchRequest++; listRequest++; recommendRequest++;
  browser.lists=[]; browser.results=[]; browser.cache.clear(); browser.tracks=[]; browser.list=null;
  $('searchBtn').disabled=false; placeholder($('searchResults'),'输入歌名或歌手，回车搜索');
  placeholder($('discoverResults'),'登录后查看推荐'); placeholder($('playlistTracks'),'暂无曲目');
  showListDetail(false); drawPlaylists();
}
function handleExpired(error) {
  if (String(error?.code)==='LOGIN_EXPIRED' || /登录.{0,4}过期/.test(String(error?.message || ''))) {
    player.stop(); void openAccount(true).catch(()=>{}); notice('登录已过期，请重新扫码');
    return true;
  }
  return false;
}
function updateAccount() {
  buttonState('accountOpen',!!account.loggedIn); $('accountOpen').classList.toggle('logged-in',!!account.loggedIn);
  hint('accountOpen',account.loggedIn?'QQ 音乐账号':'登录 QQ 音乐');
  $('logout').hidden=!account.loggedIn; $('accountName').hidden=!account.loggedIn;
  if(account.loggedIn) {
    if ($('accountDialog').open) cancelQR();
    text('accountState',account.verified===false?'登录状态待确认':account.vip?'已登录 · VIP':'已登录');
    text('accountName',account.nickname || 'QQ 用户'); artwork($('accountAvatar'),account.avatar); $('qrImage').hidden=true; $('qrRefresh').hidden=true;
  } else { text('accountName',''); artwork($('accountAvatar'),null);}
  if(!player.current) renderTrack();
}
async function statusCheck() {
  const seq=++accountRequest;
  try {const result=await api('status'); if(seq===accountRequest) {account=result || {loggedIn:false};updateAccount();}} catch {}
}
function cancelQR() {qrRequest++;clearTimeout(qrTimer);}
async function createQR() {
  cancelQR(); const token=qrRequest, deadline=Date.now()+200000;
  $('qrImage').hidden=true; $('qrRefresh').hidden=true; text('accountState','正在获取二维码…');
  function finish(msg) {$('qrImage').hidden=true; $('qrRefresh').hidden=false; text('accountState',msg);}
  try {
    const q=await api('qr');
    if(token!==qrRequest || !$('accountDialog').open) return;
    if(typeof q?.image!=='string' || !q.image) throw new Error('二维码获取失败');
    $('qrImage').src=q.image.startsWith('data:')?q.image:'data:image/png;base64,'+q.image; $('qrImage').hidden=false;
    text('accountState','请用手机 QQ 扫码登录');
    const poll=async()=>{
      if(token!==qrRequest || !$('accountDialog').open) return;
      if(Date.now()>=deadline) return finish('二维码已过期');
      try {
        const result=await api('poll');
        if(token!==qrRequest || !$('accountDialog').open) return;
        if(result.state==='success') {
          accountRequest++; account={loggedIn:true,verified:false}; updateAccount(); $('accountDialog').close();
          await statusCheck(); notice('已登录 QQ 音乐'); if(browser.tab==='lists') void getPlaylists(); return;
        }
        if(result.state==='expired' || result.state==='canceled') return finish(result.state==='expired'?'二维码已过期':'已取消登录');
        if(result.state==='scanned') text('accountState','已扫码，请在手机上确认');
        qrTimer=setTimeout(poll,2000);
      } catch(e){if(token===qrRequest) finish(message(e,'登录检查失败'));}
    };
    qrTimer=setTimeout(poll,2000);
  } catch(e){if(token===qrRequest) finish(message(e,'二维码获取失败'));}
}
async function openAccount(expired=false) {
  if(expired) {
    accountRequest++; account={loggedIn:false}; clearAccountViews(); updateAccount();
  }
  if(!expanded) await setExpanded(true);
  if(!$('accountDialog').open) $('accountDialog').showModal();
  updateAccount(); if(!account.loggedIn) void createQR();
}
async function logout() {
  if(!window.confirm('要退出迷你播放器中的 QQ 音乐账号吗？')) return;
  try {
    await api('logout'); accountRequest++;
    player.stop(); account={loggedIn:false}; clearAccountViews(); updateAccount(); $('accountDialog').close(); notice('已退出登录');
  } catch(e) {notice(message(e,'退出失败'));}
}

function applySkin(id,custom={}) {
  const theme=themes.find(t=>t[0]===id) || themes[0]; prefs.skin=theme[0]; prefs.diy={};
  colorKeys.forEach((key,i)=>{
    const override=custom?.[key];
    const value=/^#[a-f0-9]{6}$/i.test(override || '') ? (prefs.diy[key]=override) : theme[i+2];
    document.documentElement.style.setProperty(key,value); if(key==='--accent') document.body.style.removeProperty('--accent');
    const input=$('diyColors').querySelector('[data-var="'+key+'"]'); if(input) input.value=value;
  });
  for(const swatch of $('skinGrid').children) swatch.classList.toggle('active',swatch.dataset.skin===prefs.skin);
  savePrefs();
}
function setupSkins() {
  for(const theme of themes) {
    const b=document.createElement('button'); b.type='button'; b.className='swatch'; b.dataset.skin=theme[0];
    const colors=document.createElement('i'); colors.style.background='linear-gradient(90deg,'+theme[2]+' 33%,'+theme[3]+' 33% 66%,'+theme[6]+' 66%)';
    b.append(colors,cell('swatch-name',theme[1])); b.onclick=()=>applySkin(theme[0]); $('skinGrid').append(b);
  }
  for(const input of $('diyColors').querySelectorAll('[data-var]')) input.oninput=()=>applySkin(prefs.skin,{...prefs.diy,[input.dataset.var]:input.value});
  $('skinReset').onclick=()=>applySkin(prefs.skin);
  applySkin(prefs.skin,prefs.diy);
}
function applyFold(button,content,open) {$(content).hidden=!open; $(button).setAttribute('aria-expanded',String(open));}
function setupFold(button,content,key) {
  applyFold(button,content,prefs[key]!==false);
  $(button).onclick=()=>{prefs[key]=$(content).hidden; applyFold(button,content,prefs[key]); savePrefs();};
}
function command(c) {
  initSpectrum();
  if(c==='toggle') player.toggle();
  if(c==='next') player.next(1);
  if(c==='prev') player.next(-1);
}
function keyboard(e) {
  if(e.defaultPrevented || e.altKey || e.isComposing) return;
  if($('accountDialog').open || $('skinDialog').open) return;
  if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='f') {e.preventDefault(); void searchOpen(); return;}
  if(e.ctrlKey || e.metaKey || e.target.matches('input,textarea,select,[contenteditable=true]')) return;
  if(e.target.closest('button') && (e.key==='Enter' || e.key===' ')) return;
  const k=e.key.toLowerCase(), actions={' ':()=>command('toggle'), enter:()=>{if(expanded)command('toggle');}, n:()=>command('next'),p:()=>command('prev'),
    arrowleft:()=>player.seek(player.position-5), arrowright:()=>player.seek(player.position+5),
    arrowup:()=>setVolume(audio.volume+.1), arrowdown:()=>setVolume(audio.volume-.1), m:toggleMute, f:favorite,
    t:()=>applySkin(themes[(themes.findIndex(t=>t[0]===prefs.skin)+1)%themes.length][0]), escape:()=>{if(expanded) void setExpanded(false);}};
  if(actions[k]) {e.preventDefault(); actions[k]();}
}
function initiate() {
  setupSkins(); setupFold('toggleQueue','queueList','queueOpen'); setupFold('toggleBrowse','browserContent','browseOpen');
  audio.volume=Number.isFinite(prefs.volume)?Math.max(0,Math.min(1,prefs.volume)):.8; audio.muted=!!prefs.muted;
  const handlers={
    searchOpen,accountOpen:()=>openAccount(),skinOpen:async()=>{if(!expanded) await setExpanded(true);$('skinDialog').showModal();},
    accountClose:()=>$('accountDialog').close(),skinClose:()=>$('skinDialog').close(),qrRefresh:createQR,logout,
    pin:async()=>{await win('pin',!pinned);pinned=!pinned;buttonState('pin',pinned);},expand:()=>setExpanded(!expanded),
    minimize:()=>win('minimize'), close:()=>{player.save();return win('quit');},openQQ:()=>win('client'),openQQMain:()=>win('client'),
    prev:()=>command('prev'),play:()=>command('toggle'),next:()=>command('next'),fav:favorite,mode:changeMode,mute:toggleMute,
    tabSearch:()=>setTab('search'),tabLists:()=>setTab('lists'),tabDiscover:()=>setTab('discover'),
    playlistBack:()=>{listRequest++;browser.list=null;showListDetail(false);},playlistPlay:()=>{initSpectrum();player.replace(browser.tracks);},
    playlistAdd:()=>player.append(browser.tracks)
  };
  for(const [id,fn] of Object.entries(handlers)) $(id).addEventListener('click',()=>Promise.resolve().then(fn).catch(e=>notice(message(e,'操作暂时不可用'))));
  $('accountDialog').addEventListener('close',cancelQR);
  $('searchForm').addEventListener('submit',search);
  $('discoverTypes').addEventListener('click',e=>{const b=e.target.closest('[data-type]');if(b) void recommend(Number(b.dataset.type));});
  $('volume').oninput=()=>setVolume($('volume').value);
  $('seek').oninput=()=>{dragging=true;text('elapsed',timeLabel(player.duration * Number($('seek').value)/1000));};
  $('seek').onchange=()=>{const pos=player.duration * Number($('seek').value)/1000; dragging=false;player.seek(pos);};
  $('seek').onpointercancel=()=>{dragging=false;renderProgress();};
  document.addEventListener('keydown',keyboard); window.addEventListener('beforeunload',()=>player.save());
  new ResizeObserver(refreshMarquee).observe($('status').parentElement);
  const lyricSize = new ResizeObserver(measureMiniLyric);
  lyricSize.observe($('title'));
  lyricSize.observe($('miniLyric'));
  reducedMotion.addEventListener('change', measureMiniLyric);
  window.player.onCommand(command);
  if('mediaSession' in navigator) for(const [name,handler] of Object.entries({
    play:()=>{if(audio.paused && !player.loading) command('toggle');},pause:()=>{if(!audio.paused || player.loading) command('toggle');},
    nexttrack:()=>command('next'),previoustrack:()=>command('prev'),seekto:d=>player.seek(d.seekTime)
  })) {try {navigator.mediaSession.setActionHandler(name,handler);} catch {}}
  showListDetail(false); placeholder($('searchResults'),'输入歌名或歌手，回车搜索');setTab('search');renderTrack();
  api('settings').then(s=>{displayExpanded(!!s.expanded);pinned=!!s.pinned;buttonState('pin',pinned);}).catch(()=>{});
  void statusCheck();
}
initiate();