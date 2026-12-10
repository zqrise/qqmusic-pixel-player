import {snapshot, validTrack, withTranslations} from './player-utils.mjs';

const resumeKey = 'qqp.resume.v1';
export const modes = ['order','repeat','shuffle'];
export const modeNames = {order:'顺序播放', repeat:'单曲循环', shuffle:'随机播放'};

export function readStore(key, fallback) {
  try {return JSON.parse(localStorage.getItem(key)) ?? fallback;} catch {return fallback;}
}
export function writeStore(key, value) {
  try {localStorage.setItem(key, JSON.stringify(value));} catch {}
}

export class Playback {
  constructor(audio, api, hooks, prefs) {
    this.audio = audio; this.api = api; this.hooks = hooks;
    const raw = readStore(resumeKey, {});
    const saved = raw && typeof raw==='object' ? raw : {};
    this.queue = (Array.isArray(saved.queue) ? saved.queue : []).filter(validTrack);
    this.index = this.queue.length ? Math.min(this.queue.length - 1,Math.max(0,Math.trunc(saved.index)||0)) : -1;
    this.resumeAt = Math.max(0, Number(saved.position)||0);
    this.mode = modes.includes(prefs.mode) ? prefs.mode : 'order';
    this.unavailable = new Set(); this.history = []; this.lines = [];
    this.generation = 0; this.source = ''; this.loading = false; this.wanted = false;
    this.retries = 0; this.skips = 0; this.lastSave = Date.now(); this.quality = '';
    this.lastProgress = Date.now(); this.lastRecovery = 0;
    audio.crossOrigin = 'anonymous';
    audio.addEventListener('loadedmetadata', () => {
      if (!this.currentSource()) return;
      if (this.resumeAt > 0 && Number.isFinite(audio.duration)) {
        try {audio.currentTime = Math.min(this.resumeAt,Math.max(0,audio.duration - 0.1));} catch {}
      }
      this.hooks.tick();
    });
    audio.addEventListener('timeupdate', () => {
      if (!this.currentSource()) return;
      this.resumeAt = audio.currentTime;
      this.lastProgress = Date.now();
      if (Date.now() - this.lastSave > 8000) this.save();
      this.hooks.tick();
    });
    audio.addEventListener('playing', () => {
      if (!this.currentSource()) return;
      this.loading = false; this.skips = 0; this.lastProgress = Date.now();
      if (this.current && this.unavailable.delete(this.current.mid)) this.hooks.track();
      this.hooks.transport();
    });
    audio.addEventListener('pause', () => {
      if (this.currentSource()) this.save();
      this.hooks.transport();
    });
    audio.addEventListener('waiting', () => { if (this.currentSource()) { this.loading = true; this.hooks.transport(); }});
    audio.addEventListener('canplay', () => { if (this.currentSource()) { this.loading = false; this.hooks.transport(); }});
    audio.addEventListener('ended', () => {
      if (this.currentSource()) this.next(1,'ended');
    });
    audio.addEventListener('error', () => {
      if (this.currentSource() && this.wanted) this.recover('音频播放失败');
    });
    this.watchdog = setInterval(() => {
      if (!this.wanted || (!this.source && !this.loading) || audio.ended || audio.seeking) return;
      const now = Date.now();
      if (now - this.lastProgress > (this.loading ? 15000 : 5000) && now - this.lastRecovery >= 15000) this.recover('播放连接超时');
    },1500);
  }
  get current() { return this.queue[this.index]; }
  get position() { return this.currentSource() && this.audio.readyState >= 1 ? this.audio.currentTime : this.resumeAt; }
  get duration() { return this.currentSource() && Number.isFinite(this.audio.duration) ? this.audio.duration : Number(this.current?.duration) || 0; }
  currentSource() {return Boolean(this.source && this.audio.currentSrc === this.source);}
  save() {
    this.lastSave = Date.now();
    writeStore(resumeKey,{queue:this.queue.map(snapshot),index:this.index,position:this.position});
  }
  resetAudio() {
    this.source = ''; this.loading = false; this.wanted = false;
    this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load();
    clearTimeout(this.skipTimer);
  }
  select(index, position=0, auto=false) {
    if (!this.queue[index]) return;
    if (!auto) this.skips = 0;
    this.retries = 0; this.lastRecovery = 0;
    this.load(index, position);
  }
  async load(index, position, force=false) {
    const token = ++this.generation;
    this.resetAudio(); this.index = index; this.resumeAt = position;
    this.wanted = true; this.loading = true; this.quality = '';
    this.lastProgress = Date.now();
    const song = this.current;
    this.lines = []; this.save(); this.hooks.track(); this.hooks.tick();
    this.api('lyric',{mid:song.mid}).then(result => {
      if (token !== this.generation) return;
      this.lines = withTranslations(result?.lrc, result?.trans); this.hooks.tick();
    }).catch(()=>{});
    if (!song.cover || song.albumMid) this.api('cover',{mid:song.mid,albumMid:song.albumMid}).then(result=>{
      if (token !== this.generation || !result?.cover) return;
      song.cover = result.cover; this.hooks.artwork();
    }).catch(()=>{});
    try {
      const result = await this.api('stream',{mid:song.mid,force});
      if (token !== this.generation) return;
      if (!result?.url) throw Object.assign(new Error('此曲暂无可播放音源'),{code:'NO_STREAM'});
      this.source = new URL(result.url,document.baseURI).href;
      this.audio.src = this.source; this.quality = result.qualityLabel || '';
      this.lastProgress = Date.now(); this.hooks.transport();
      if (this.wanted) await this.audio.play();
      else this.loading = false;
    } catch (err) {
      if (token !== this.generation) return;
      const code = String(err.code || '') + ' ' + String(err.message || '');
      if (/LOGIN_(REQUIRED|EXPIRED)|登录/.test(code)) {
        this.wanted = false; this.loading = false;
        this.hooks.login(); this.hooks.notice('请登录 QQ 音乐后播放');
      } else if (err.name === 'NotAllowedError') {
        this.wanted = false; this.loading = false; this.hooks.notice('点击播放按钮开始播放');
      } else if (err.name !== 'AbortError' && this.wanted) {
        if (this.source && !/NO_STREAM/.test(code)) this.recover('音频暂时无法播放');
        else {
          const unavailable=/NO_STREAM|无音源|暂无可播放音源|权限|版权/.test(code);
          this.failed(unavailable ? '此曲暂无可播放音源' : '获取音源失败',unavailable);
        }
      }
      this.hooks.transport();
    }
  }
  recover(message) {
    if (!this.wanted) return;
    if (this.retries >= 2) { this.failed(message); return; }
    this.retries++; this.lastRecovery = Date.now(); this.load(this.index,this.position,true);
  }
  failed(message, unavailable=true) {
    const token = ++this.generation;
    this.resetAudio();
    if (unavailable) this.unavailable.add(this.current.mid);
    this.skips++;
    this.hooks.notice(message);
    this.hooks.track();
    if (this.skips >= this.queue.length) {this.hooks.notice('队列中没有更多可播放的歌曲'); return;}
    this.skipTimer = setTimeout(()=>{
      if (token !== this.generation) return;
      this.next(1,'skip');
    },1500);
  }
  toggle() {
    if (this.wanted && (this.loading || !this.audio.paused)) {
      this.wanted = false; this.loading = false; this.audio.pause(); this.save(); this.hooks.transport();
    } else if (this.source && !this.audio.error) {
      this.wanted = true; this.lastProgress = Date.now();
      this.audio.play().catch(()=>{this.wanted = false; this.hooks.transport();});
    } else if (this.current) this.select(this.index,this.resumeAt);
    else this.hooks.empty();
  }
  next(direction, reason='manual') {
    const size = this.queue.length;
    if (!size) return;
    let index = (this.index + direction + size) % size;
    if (reason === 'skip') {
      let count=0;
      while (count++ < size && this.unavailable.has(this.queue[index].mid)) index = (index + 1) % size;
      if (count>size) { this.hooks.notice('队列中没有可播放的歌曲'); return; }
    } else if (this.mode === 'repeat' && reason === 'ended') {
      index = this.index;
    } else if (this.mode === 'shuffle' && size>1) {
      if (direction < 0 && this.history.length) index = this.history.pop();
      else {
        this.history.push(this.index); if (this.history.length>80) this.history.shift();
        index = (this.index + 1 + Math.floor(Math.random()*(size-1))) % size;
      }
    }
    this.select(index,0,reason !== 'manual');
  }
  replace(songs, index=0) {
    const safe = songs.filter(validTrack);
    if (!safe[index]) return;
    this.queue = safe.slice(); this.history = []; this.unavailable.clear(); this.select(index);
  }
  append(songs) {
    const items = songs.filter(validTrack);
    if (!items.length) return;
    this.queue.push(...items);
    if (this.index < 0) this.index = 0;
    this.save(); this.hooks.track(); this.hooks.notice('已加入队列 · '+items.length+' 首');
  }
  remove(index) {
    if (!this.queue[index]) return;
    const active = this.wanted;
    this.queue.splice(index,1); this.history = [];
    if (index === this.index) {
      this.generation++; this.resetAudio(); this.lines = []; this.quality = ''; this.resumeAt = 0;
      this.index = Math.min(index,this.queue.length - 1);
      if (this.current && active) {this.select(this.index); return;}
    } else if (index < this.index) this.index--;
    this.save(); this.hooks.track(); this.hooks.tick();
  }
  seek(seconds) {
    if (!this.current || !Number.isFinite(seconds)) return;
    const pos = Math.max(0,Math.min(this.duration,seconds));
    this.resumeAt = pos;
    if (this.currentSource() && this.audio.readyState>=1) this.audio.currentTime=pos;
    this.save(); this.hooks.tick();
  }
  stop() {
    this.resumeAt = this.position; this.generation++; this.resetAudio(); this.quality = ''; this.save(); this.hooks.transport();
  }
}