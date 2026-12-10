import qqmusic from 'qqmusic-api-enhanced';
import { createMediaProxy } from './media-proxy.mjs';

const anonymous = { loggedIn: false, verified: false, nickname: '', avatar: '', vip: false };
const qualities = [['flac', '无损'], ['320', 'HQ 320K'], ['128', '128K'], ['try', '试听']];
const isMid = value => typeof value === 'string' && /^[a-zA-Z0-9]{5,40}$/.test(value);

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function songMid(value) {
  if (!isMid(value)) fail('INVALID', '歌曲编号无效');
  return value;
}
function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function number(value, fallback, low, high) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : fallback;
}
function coverUrl(albumMid) {
  return isMid(albumMid) ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + albumMid + '.jpg' : '';
}
function arrayAt(...values) {
  return values.find(value => Array.isArray(value) && value.length) || [];
}
function checked(reply) {
  const code = Number(reply.body?.code ?? 0);
  if (reply.status === 401 || [301, 401, 1000].includes(code)) {
    fail('LOGIN_EXPIRED', '登录已过期，请重新扫码');
  }
  if (code === 2001 || reply.status === 429) fail('SERVICE_BUSY', 'QQ 音乐暂时繁忙，请稍后重试');
  if (reply.status !== 200 || ![0, 200].includes(code)) fail('UPSTREAM', 'QQ 音乐暂时无法完成请求');
  return reply.body;
}

// Different API methods wrap songs and playlists in different envelopes.
function playlistRows(body) {
  const rows = [];
  const seen = new Set();
  function visit(value, depth) {
    if (!value || typeof value !== 'object' || depth > 7) return;
    const id = String(value.tid || value.dissid || value.disstid || '');
    if (id && /^\d{1,16}$/.test(id) && (value.dirName || value.dissname || value.name || value.title)) {
      if (!seen.has(id)) { seen.add(id); rows.push({ id, value }); }
      return;
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(body, 0);
  return rows;
}

export async function createMusicService({ loadCredentials, saveCredentials, clearCredentials, client = qqmusic }) {
  let credentials = await loadCredentials();
  let loggedOut = false;
  let version = 0;
  let qrVersion = 0;
  let ticket;
  let storage = Promise.resolve();
  const streams = new Map();
  const recommendations = new Map();
  const proxy = await createMediaProxy();

  // Serialize credential refresh, account switches and logout writes.
  function write(operation) {
    const result = storage.then(operation);
    storage = result.catch(() => {});
    return result;
  }
  function invalidateMedia() {
    streams.clear();
    recommendations.clear();
    proxy.clear();
  }
  async function request(method, args) {
    try {
      return await client[method](args);
    } catch {
      fail('NETWORK', '连接 QQ 音乐失败，请检查网络后重试');
    }
  }
  function current(currentVersion) {
    if (version !== currentVersion) fail('SESSION_CHANGED', '账号状态已变更，请重试');
  }
  async function query(method, args) {
    if (!credentials?.cookie || loggedOut) fail('LOGIN_REQUIRED', '请使用手机 QQ 扫码登录');
    const at = version;
    const params = { ...args, cookie: credentials.cookie };
    let reply = await request(method, params);
    if (method === 'search' && Number(reply.body?.code) === 2001) {
      await new Promise(resolve => setTimeout(resolve, 900));
      current(at);
      reply = await request(method, params);
    }
    current(at);
    const codes = [reply.body?.code, reply.body?.raw?.code].map(Number);
    if (reply.status === 401 || codes.some(code => [301, 401, 1000].includes(code))) {
      loggedOut = true;
      invalidateMedia();
      fail('LOGIN_EXPIRED', '登录已过期，请重新扫码');
    }
    // A quality can be forbidden even though a lower quality is authorized.
    if (method === 'song_url' && (reply.status === 403 || codes.includes(104003))) return { data: [] };
    return checked(reply);
  }

  function song(row) {
    const item = row?.songInfo || row?.songinfo || row?.track_info || row?.musicData || row?.song || row;
    const mid = item?.mid || item?.songmid || item?.songMid;
    if (!isMid(mid)) return null;
    const singers = item.singer || item.singers || item.singerList;
    const artist = Array.isArray(singers) ? singers.map(s => typeof s === 'string' ? s : s?.name || s?.title).filter(Boolean).join(' / ') : singers;
    const albumMid = item.album?.mid || item.albummid || item.albumMid || '';
    const album = typeof item.album === 'string' ? item.album : item.album?.name || item.album?.title || item.albumname;
    let image = item.album?.picUrl || item.album?.picurl || item.picUrl || item.cover;
    return {
      mid, title: text(item.title || item.name || item.songname) || '未命名歌曲',
      artist: text(artist || item.artist || item.singername) || '未知歌手',
      album: text(album), albumMid: isMid(albumMid) ? albumMid : '',
      cover: image && proxy.register('img', image) || proxy.register('img', coverUrl(albumMid)),
      duration: number(item.interval ?? item.duration, 0, 0, 86400),
      payPlay: Boolean(Number(item.pay?.pay_play ?? item.payPlay ?? 0))
    };
  }
  const songs = rows => rows.map(song).filter(Boolean);
  async function status() {
    if (!credentials?.cookie) return { ...anonymous };
    const at = version;
    const before = credentials;
    let reply;
    try { reply = await request('login_status', { cookie: before.cookie }); }
    catch { current(at); return { ...anonymous, loggedIn: !loggedOut }; }
    current(at);
    const b = reply.body || {};
    const verified = reply.status === 200 && b.isLogin === true;
    // The package returns the same 301 wrapper after a transport failure, but the
    // upstream data then lacks a status code. Keep that session unverified.
    const rejected = reply.status === 401 || [401, 1000].includes(Number(b.data?.code)) ||
      (b.isLogin === false && Number(b.code) === 301 && b.data?.code != null && Number(b.data.code) !== 0);
    if (verified) loggedOut = false;
    if (rejected && !verified) { loggedOut = true; invalidateMedia(); }
    if (b.cookieStr && b.cookieStr !== before.cookie && !loggedOut) {
      await write(async () => {
        current(at);
        if (before !== credentials) return;
        const next = { ...before, cookie: b.cookieStr, expiresAt: b.expiresAt || before.expiresAt || null };
        await saveCredentials(next);
        current(at);
        credentials = next;
      });
    }
    current(at);
    return { loggedIn: !loggedOut, verified, nickname: verified ? text(b.nickname) : '',
      avatar: verified ? proxy.register('img', b.avatarUrl) : '', vip: verified && b.vip?.vipStatus === 'vip' };
  }

  async function startQr() {
    const at = ++qrVersion;
    ticket = null;
    const result = checked(await request('login_qr_create', { type: 'qq' }));
    if (at !== qrVersion) fail('CANCELED', '二维码已刷新');
    if (!result.qrsig || !/^data:image\/png;base64,[a-z\d+/=]+$/i.test(result.qrimg || '')) {
      fail('LOGIN_FAILED', 'QQ 登录二维码获取失败');
    }
    ticket = { qrsig: result.qrsig, ptqrtoken: result.ptqrtoken, guid: result.guid,
      until: Date.now() + 200000, pending: null };
    return { image: result.qrimg };
  }
  async function checkQr(t) {
    const reply = await request('login_qr_check', { type: 'qq', qrsig: t.qrsig, ptqrtoken: t.ptqrtoken, guid: t.guid });
    if (ticket !== t) return { state: 'canceled' };
    const b = reply.body || {};
    const states = { 65: 'expired', 800: 'expired', 67: 'scanned', 802: 'scanned',
      53: 'canceled', 68: 'canceled', 803: 'canceled', 66: 'waiting', 801: 'waiting' };
    const state = states[b.code];
    if (state) {
      if (state === 'expired' || state === 'canceled') ticket = null;
      return { state };
    }
    if (reply.status !== 200 || b.code !== 200 || !b.cookieStr) {
      const messages = { device_limit: 'QQ 音乐登录设备数量已达上限', rate_limited: '登录过于频繁，请稍后再试',
        account_restricted: 'QQ 音乐暂时限制了该账号登录' };
      fail('LOGIN_FAILED', messages[b.reason] || 'QQ 登录失败，请刷新二维码重试');
    }
    const next = { type: 'qq', cookie: b.cookieStr, guid: b.guid || t.guid,
      savedAt: new Date().toISOString(), expiresAt: b.expiresAt || null };
    return write(async () => {
      if (ticket !== t) return { state: 'canceled' };
      await saveCredentials(next);
      if (ticket !== t) {
        if (credentials?.cookie) await saveCredentials(credentials);
        else await clearCredentials();
        return { state: 'canceled' };
      }
      credentials = next;
      loggedOut = false;
      version++;
      ticket = null;
      invalidateMedia();
      return { state: 'success' };
    });
  }

  async function call(action, arg = {}) {
    if (action === 'status') return status();
    if (action === 'qr') return startQr();
    if (action === 'poll') {
      if (!ticket || ticket.until <= Date.now()) { ticket = null; return { state: 'expired' }; }
      const t = ticket;
      t.pending ??= checkQr(t).finally(() => { t.pending = null; });
      return t.pending;
    }
    if (action === 'logout') {
      qrVersion++;
      version++;
      ticket = null;
      credentials = null;
      loggedOut = true;
      invalidateMedia();
      await write(() => clearCredentials());
      return { ...anonymous };
    }
    if (action === 'search') {
      const keywords = text(typeof arg === 'string' ? arg : arg.keywords, 80);
      if (!keywords) fail('INVALID', '请输入歌名或歌手');
      const b = await query('search', { keywords, type: 0, page: number(arg.page, 1, 1, 50), limit: number(arg.limit, 30, 1, 50) });
      return songs(arrayAt(b.songs, b.data?.song?.list, b.data?.item_song, b.data?.item_song?.items));
    }
    if (action === 'playlists') {
      const b = await query('user_playlist', {});
      return playlistRows(b.playlists || b.data || b).map(({ id, value: p }) => ({
        id, name: text(p.dirName || p.dissname || p.name || p.title),
        count: number(p.songNum ?? p.songnum ?? p.song_cnt ?? p.songCount, 0, 0, 1000000),
        cover: proxy.register('img', p.coverUrl || p.cover || p.picUrl || p.picurl || p.logo)
      }));
    }
    if (action === 'tracks') {
      const id = String(arg.id || '');
      if (!/^\d{1,16}$/.test(id)) fail('INVALID', '歌单编号无效');
      const b = await query('playlist_track_all', { id, limit: 1000, offset: number(arg.offset, 0, 0, 1000000) });
      return songs(arrayAt(b.songs, b.raw?.songlist));
    }
    if (action === 'recommend') {
      const type = number(arg.type, 1, 1, 6);
      const cached = recommendations.get(type);
      if (cached?.until > Date.now()) return cached.list;
      const b = await query('recommend_songs', { type });
      const list = songs(arrayAt(b.data?.songlist, b.data?.data?.songlist, b.songlist, b.songs));
      recommendations.set(type, { until: Date.now() + 300000, list });
      return list;
    }
    if (action === 'cover') {
      if (isMid(arg.albumMid)) return { cover: proxy.register('img', coverUrl(arg.albumMid)) };
      const b = await query('song_detail', { id: songMid(arg.mid) });
      return { cover: song(b.data)?.cover || '' };
    }
    if (action === 'lyric') {
      const b = await query('lyric', { id: songMid(arg.mid), qrc: true, trans: true });
      return { lrc: text(b.lyric, 1500000), trans: text(b.trans, 1500000) };
    }
    if (action === 'stream') {
      const mid = songMid(arg.mid);
      const cached = streams.get(mid);
      if (!arg.force && cached?.until > Date.now() && !loggedOut) return cached.data;
      const at = version;
      for (const [quality, qualityLabel] of qualities) {
        current(at);
        const b = await query('song_url', { id: mid, type: quality });
        const url = proxy.register('audio', b.data?.[0]?.url);
        if (!url) continue;
        const data = { url, quality, qualityLabel };
        if (streams.size >= 1000) streams.delete(streams.keys().next().value);
        streams.set(mid, { until: Date.now() + 7 * 60000, data });
        return data;
      }
      fail('NO_STREAM', '这首歌暂无可播放音源');
    }
    fail('INVALID', '操作无效');
  }
  return { call, close() {
    qrVersion++;
    version++;
    ticket = null;
    proxy.close();
  } };
}
