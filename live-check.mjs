// Network checks use only public catalogue data and an isolated login challenge.
import api from 'qqmusic-api-enhanced';
import { createMediaProxy } from './media-proxy.mjs';

export async function liveCheck(music, extended = false, probeAudio) {
  const proxy = await createMediaProxy();
  const checks = [];
  const needsAccount = ['手机确认扫码、账号资料和重启登录', '个人歌单、账号音质权限与会员曲目'];
  async function check(name, task) {
    try {
      const details = await task();
      checks.push({ name, ok: true, ...details });
    } catch {
      checks.push({ name, ok: false });
    }
  }
  function expect(condition) {
    if (!condition) throw new Error('Unsuccessful response');
  }
  let candidates = [];
  let localStream;
  try {
    await Promise.all([
      check('手机 QQ 二维码与登录状态轮询', async () => {
        const { image } = await music.call('qr');
        const picture = Buffer.from(image.split(',')[1], 'base64');
        expect(picture.readUInt32BE(0) === 0x89504e47 && picture.readUInt32BE(16) > 64);
        const { state } = await music.call('poll');
        expect(state === 'waiting' || state === 'scanned');
        return { width: picture.readUInt32BE(16), state };
      }),
      check('公开推荐曲目', async () => {
        const reply = await api.recommend_songs({ type: 1 });
        candidates = (reply.body.data?.songlist || []).filter(s => /^[a-z0-9]{5,40}$/i.test(s.mid));
        expect(reply.status === 200 && candidates.length);
        return { count: candidates.length };
      })
    ]);

    await Promise.all([
      check('真实音源与分段读取', async () => {
        const ids = candidates.slice(0, 12).map(s => s.mid);
        expect(ids.length);
        for (const quality of ['128', 'try']) {
          const result = await api.song_url({ id: ids, type: quality });
          const sources = result.body.data.filter(s => s.url).slice(0, 4);
          for (const source of sources) {
            const url = proxy.register('audio', source.url);
            if (!url) continue;
            const response = await fetch(url, { headers: { Range: 'bytes=0-2047' }, signal: AbortSignal.timeout(20000) });
            if (response.status !== 206 || !/^bytes 0-2047\//.test(response.headers.get('content-range') || '')) {
              await response.body?.cancel();
              continue;
            }
            const bytes = (await response.arrayBuffer()).byteLength;
            if (bytes !== 2048) continue;
            localStream = url;
            return { quality, status: response.status, bytes };
          }
        }
        throw new Error('No public playable track');
      }),
      check('真实专辑封面', async () => {
        const sample = candidates.find(s => /^[a-z0-9]{5,40}$/i.test(s.album?.mid));
        expect(sample);
        const url = proxy.register('img', 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + sample.album.mid + '.jpg');
        const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
        expect(response.ok && response.headers.get('content-type')?.startsWith('image/'));
        const bytes = (await response.arrayBuffer()).byteLength;
        expect(bytes > 128);
        return { bytes };
      }),
      ...(extended ? [
        check('公开搜索', async () => {
          const params = { keywords: '晴天', type: 0, limit: 3 };
          let reply = await api.search(params);
          if (reply.body.code === 2001) {
            await new Promise(resolve => setTimeout(resolve, 900));
            reply = await api.search(params);
          }
          expect(reply.status === 200 && reply.body.songs?.length);
          return { count: reply.body.songs.length };
        }),
        check('公开曲目歌词', async () => {
          for (const song of candidates.slice(0, 3)) {
            const result = await api.lyric({ id: song.mid, qrc: true, trans: true });
            if (result.body.code === 0 && result.body.lyric?.length &&
                /\[\d+,\d+\]|\[\d+:\d+|<line\s/i.test(result.body.lyric)) {
              return { characters: result.body.lyric.length };
            }
          }
          throw new Error('No lyrics');
        })
      ] : [])
    ]);
    if (probeAudio) {
      await check('播放器解码并推进播放时间', async () => {
        expect(localStream && await probeAudio(localStream));
        return {};
      });
    }
    return { ok: checks.every(test => test.ok), checks, needsAccount };
  } finally { proxy.close(); }
}
