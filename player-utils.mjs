export const themes = [
  ['neon','霓虹','#15221f','#22332d','#456052','#e2eee2','#bbef92','#a4bba8'],
  ['gameboy','掌机','#172515','#30432a','#60714b','#deedba','#a5cb75','#b5c79c'],
  ['amber','琥珀','#231b12','#352b1b','#644a28','#f4e6c7','#ffc46e','#cbb58d'],
  ['vapor','蒸汽波','#231c32','#322744','#665077','#f4e6ff','#f4a4de','#c1adc9'],
  ['ice','冰原','#14252e','#21343f','#405c68','#ddf7fa','#96e9f3','#a6bec7'],
  ['arcade','街机','#211a2c','#33253f','#654b78','#f1e7fa','#ffc15d','#c4aacf'],
  ['mono','黑白','#1b1c1c','#2b2d2d','#535757','#f0f1ee','#d2d9ce','#b5bab7'],
  ['sakura','樱花','#31222a','#46313b','#785360','#fce8f1','#ffb1cf','#d7b3c1'],
  ['ocean','深海','#10222c','#1e3642','#3c616f','#dff3fa','#79d6ed','#a0becb'],
  ['coffee','咖啡','#281e18','#3c3028','#705644','#f5ead7','#deb484','#ceb69d'],
  ['forest','森林','#15271e','#21392b','#45664d','#e0f1df','#96dc8d','#acc8ac'],
  ['sunset','落日','#2f2021','#43302f','#77514c','#f9e8db','#ffac79','#d4b6a8'],
  ['cyber','赛博','#161c2c','#222d41','#415371','#e0efff','#58e6db','#a1b5ce'],
  ['blood','血月','#2b181c','#3e242a','#75444d','#f9e8e8','#ff8893','#d5a7ad'],
  ['mint','薄荷','#142723','#203b34','#42695c','#def7e9','#9ee9bb','#a3cab8'],
  ['lavender','薰衣草','#252137','#352f4a','#62557d','#f3ecff','#c9adfa','#c1b2d2'],
  ['desert','沙丘','#2a251b','#3c3528','#706248','#f1e9d6','#e3c172','#cdc0a3'],
  ['midnight','午夜','#151a29','#232b3e','#46516a','#e4e9fc','#9eacff','#adb7d2'],
  ['cherry','樱桃','#2f1b23','#442735','#734655','#f7e6ec','#f797b4','#d5acba'],
  ['matrix','矩阵','#102017','#1a3022','#385a40','#daf4df','#7bea95','#9abd9e']
];
export const colorKeys = ['--bg','--panel','--border','--text','--accent','--muted'];

export function timeLabel(seconds) {
  const t = Math.max(0, Math.floor(Number(seconds) || 0));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

export function lyricLines(raw) {
  if (typeof raw !== 'string' || !raw) return [];
  const content = raw.slice(0, 600000).replaceAll('&#10;', '\n').replaceAll('&#13;', '\n')
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'").replaceAll('&amp;', '&');
  const offset = Number(content.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] || '0') / 1000;
  const lyrics = [];
  function add(at, body) {
    const words = body.replace(/\(\d+,\d+(?:,\d+)?\)/g, '').replace(/<[^>]+>/g, '').trim();
    if (words && Number.isFinite(at)) lyrics.push({ at: Math.max(0, at - offset), words });
  }
  for (const match of content.matchAll(/<line\b[^>]*\bstartTime=["'](\d+)["'][^>]*>([\s\S]*?)<\/line>/gi)) {
    add(Number(match[1]) / 1000, match[2]);
  }
  if (!lyrics.length) {
    const body = content.match(/\bLyricContent="([\s\S]*?)"\s*\/?>/i)?.[1] || content;
    for (const line of body.split(/\r?\n/)) {
      const tag = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      const stamps = [...line.matchAll(tag)];
      if (stamps.length) {
        const words = line.replace(tag, '');
        for (const m of stamps) add(+m[1] * 60 + +m[2] + Number('0.' + (m[3] || '0')), words);
      } else {
        const qrc = line.match(/\[(\d+),\d+\](.*)/);
        if (qrc) add(Number(qrc[1]) / 1000, qrc[2]);
      }
    }
  }
  return lyrics.sort((a,b) => a.at - b.at).slice(0,600);
}

export function withTranslations(raw, trans) {
  const lines = lyricLines(raw);
  const translations = lyricLines(trans);
  let i = 0;
  for (const line of lines) {
    while (i + 1 < translations.length && Math.abs(translations[i + 1].at - line.at) <= Math.abs(translations[i].at - line.at)) i++;
    if (translations[i] && Math.abs(translations[i].at - line.at) <= 0.401) line.translation = translations[i].words;
  }
  return lines;
}

export function lookupLine(lines, position) {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (lines[mid].at <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function snapshot(song) {
  const { mid, title, artist, album, albumMid, duration, payPlay } = song;
  return { mid, title, artist, album, albumMid, duration, payPlay };
}
export function validTrack(song) {
  return song && typeof song.mid === 'string' && /^[A-Za-z0-9]{5,40}$/.test(song.mid);
}