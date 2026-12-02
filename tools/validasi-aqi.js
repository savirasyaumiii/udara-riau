/* validasi-aqi.js - membandingkan AQI model Open-Meteo dengan hasil UKUR stasiun (WAQI).
   Tanpa paket tambahan, hanya Node.js 18 atau lebih baru. Jalankan dari folder udara-riau.

   Tiga perintah:
     node tools/validasi-aqi.js stasiun                   daftar stasiun WAQI di sekitar Riau (untuk memilih --uid)
     node tools/validasi-aqi.js ambil [--uid 8288]        mencatat satu baris (stasiun + model) ke data/validasi.csv
     node tools/validasi-aqi.js hitung [data/validasi.csv] menghitung selisih model dan stasiun

   Token WAQI dibaca dari variabel WAQI_TOKEN atau opsi --token (token gratis: https://aqicn.org/data-platform/token).
   Bentuk cara kerja: setiap kali "ambil" dijalankan, dicatat bacaan stasiun terakhir dan nilai model pada JAM YANG SAMA
   dengan bacaan itu (bukan nilai "sekarang"), sehingga keduanya benar-benar dapat dibandingkan. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..');
const ctx = vm.createContext({ TextDecoder });
['data.js', 'logic.js'].forEach(f => vm.runInContext(fs.readFileSync(path.join(APP, 'js', f), 'utf8'), ctx));
const kategoriIdx = vm.runInContext('kategoriIdx', ctx), pmDariAQI = vm.runInContext('pmDariAQI', ctx);
const KOTAK = vm.runInContext('KOTAK_API', ctx);            // [barat, selatan, timur, utara]
const STASIUN_UTAMA = vm.runInContext('STASIUN_BMKG.waqi', ctx);
const API = { waqi: 'https://api.waqi.info', udara: 'https://air-quality-api.open-meteo.com/v1/air-quality' };
const KOLOM = ['dicatat_utc', 'uid', 'nama', 'st_waktu', 'st_aqi', 'st_pm25', 'om_aqi', 'om_pm25'];

/* ---------- pengambilan data ---------- */
async function getJSON(url, f) {
  const r = await (f || fetch)(url);
  if (!r.ok) throw new Error('HTTP ' + r.status + ' dari ' + url.replace(/token=[^&]+/, 'token=***'));
  return r.json();
}

/* Bacaan terakhir sebuah stasiun WAQI. Hasil: {uid, nama, la, lo, waktu(ms), aqi, pm25(µg/m³ atau null)} */
async function bacaStasiun(uid, token, f) {
  const j = await getJSON(API.waqi + '/feed/@' + uid + '/?token=' + encodeURIComponent(token), f);
  if (j.status !== 'ok') throw new Error('WAQI menolak: ' + JSON.stringify(j.data));
  const d = j.data, aqi = +d.aqi, ms = Date.parse(d.time && d.time.iso);
  if (!isFinite(aqi) || !isFinite(ms) || aqi < 0 || aqi > 500) throw new Error('bacaan stasiun tidak valid');
  const sub = d.iaqi && d.iaqi.pm25 ? +d.iaqi.pm25.v : NaN;
  return { uid, nama: String(d.city.name), la: +d.city.geo[0], lo: +d.city.geo[1], waktu: ms, aqi: Math.round(aqi),
    pm25: isFinite(sub) && sub >= 0 && sub <= 500 ? pmDariAQI(sub) : null };
}

/* Bacaan stasiun dianggap basi bila lebih tua dari MAKS_UMUR_JAM: model Open-Meteo hanya diminta 2 hari ke belakang,
   sehingga bacaan yang lebih tua tidak punya pasangan dan stasiun itu dilewati (bukan dianggap galat). */
const MAKS_UMUR_JAM = 36;
const basi = (waktuMs, sekarangMs, jam) => sekarangMs - waktuMs > (jam == null ? MAKS_UMUR_JAM : jam) * 3600e3;

/* Nilai model Open-Meteo di titik stasiun pada jam bacaan stasiun (jam UTC dibulatkan ke bawah). */
async function bacaModel(la, lo, waktuMs, f) {
  const q = '?latitude=' + la + '&longitude=' + lo + '&hourly=us_aqi,pm2_5&past_days=2&forecast_days=1&timezone=UTC';
  const j = await getJSON(API.udara + q, f), h = j.hourly;
  const jam = new Date(Math.floor(waktuMs / 3600e3) * 3600e3).toISOString().slice(0, 13) + ':00';
  const i = h && Array.isArray(h.time) ? h.time.indexOf(jam) : -1;
  if (i < 0 || h.us_aqi[i] == null) throw new Error('model belum punya nilai untuk jam ' + jam + ' UTC');
  return { aqi: Math.round(h.us_aqi[i]), pm25: h.pm2_5[i] == null ? null : +h.pm2_5[i] };
}

/* ---------- CSV ---------- */
const kutip = s => /[",\n]/.test(s) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s);
function barisCSV(b) { return KOLOM.map(k => kutip(b[k] == null ? '' : b[k])).join(','); }
function bacaCSV(teks) {
  const baris = []; let cur = [], s = '', q = false;
  for (let i = 0; i < teks.length; i++) {
    const c = teks[i];
    if (q) { if (c === '"' && teks[i + 1] === '"') { s += '"'; i++; } else if (c === '"') q = false; else s += c; }
    else if (c === '"') q = true;
    else if (c === ',') { cur.push(s); s = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && teks[i + 1] === '\n') i++; cur.push(s); s = ''; if (cur.length > 1 || cur[0]) baris.push(cur); cur = []; }
    else s += c;
  }
  if (s || cur.length) { cur.push(s); baris.push(cur); }
  const [kop, ...isi] = baris;
  return isi.map(r => Object.fromEntries(kop.map((k, i) => [k, r[i]])));
}

/* Tambahkan satu catatan; lewati bila bacaan stasiun yang sama (uid + waktu) sudah ada. Hasil: true bila ditulis. */
function simpan(berkas, b) {
  fs.mkdirSync(path.dirname(berkas), { recursive: true });
  const ada = fs.existsSync(berkas) ? fs.readFileSync(berkas, 'utf8') : '';
  if (ada && bacaCSV(ada).some(r => r.uid === String(b.uid) && r.st_waktu === b.st_waktu)) return false;
  fs.appendFileSync(berkas, (ada ? '' : KOLOM.join(',') + '\n') + barisCSV(b) + '\n');
  return true;
}

/* ---------- statistik ---------- */
function statistik(pasang) {            // pasang = [[stasiun, model], ...]
  const n = pasang.length; if (!n) return null;
  const d = pasang.map(([s, m]) => m - s), rata = a => a.reduce((x, y) => x + y, 0) / a.length;
  const ms = rata(pasang.map(p => p[0])), mm = rata(pasang.map(p => p[1]));
  let sxy = 0, sxx = 0, syy = 0;
  pasang.forEach(([s, m]) => { sxy += (s - ms) * (m - mm); sxx += (s - ms) ** 2; syy += (m - mm) ** 2; });
  return { n, mae: rata(d.map(Math.abs)), rmse: Math.sqrt(rata(d.map(x => x * x))), bias: rata(d),
    r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null, rataStasiun: ms, rataModel: mm };
}
function hitung(baris) {
  const unik = new Map();               // satu bacaan stasiun (uid + waktu) dihitung sekali
  baris.forEach(r => unik.set(r.uid + '|' + r.st_waktu, r));
  const R = [...unik.values()].filter(r => isFinite(+r.st_aqi) && isFinite(+r.om_aqi) && r.st_aqi !== '' && r.om_aqi !== '');
  const aqi = R.map(r => [+r.st_aqi, +r.om_aqi]);
  const pm = R.filter(r => r.st_pm25 !== '' && r.om_pm25 !== '').map(r => [+r.st_pm25, +r.om_pm25]);
  const sama = aqi.filter(([s, m]) => kategoriIdx(s) === kategoriIdx(m)).length;
  const lebihRendah = aqi.filter(([s, m]) => kategoriIdx(m) < kategoriIdx(s)).length;
  const wkt = R.map(r => Date.parse(r.st_waktu)).filter(isFinite).sort((a, b) => a - b);
  return { n: R.length, aqi: statistik(aqi), pm25: statistik(pm), kategoriSama: aqi.length ? sama / aqi.length : null,
    modelLebihRendah: aqi.length ? lebihRendah / aqi.length : null, dari: wkt[0], sampai: wkt[wkt.length - 1], stasiun: [...new Set(R.map(r => r.nama))] };
}
const f1 = x => x == null ? '-' : (Math.round(x * 10) / 10).toString().replace('.', ',');
function ringkas(h) {
  if (!h.n) return 'Belum ada pasangan data. Jalankan perintah "ambil" dulu.';
  const wib = ms => new Date(ms + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' WIB';
  const L = ['Validasi AQI model Open-Meteo terhadap stasiun ' + h.stasiun.join(', '),
    'Periode: ' + wib(h.dari) + ' sampai ' + wib(h.sampai) + ', ' + h.n + ' pasang bacaan.', ''];
  if (h.aqi) L.push('US AQI (keseluruhan)',
    '  rata-rata stasiun ' + f1(h.aqi.rataStasiun) + ', rata-rata model ' + f1(h.aqi.rataModel),
    '  MAE (selisih mutlak rata-rata) ' + f1(h.aqi.mae) + ', RMSE ' + f1(h.aqi.rmse) + ', bias (model - stasiun) ' + f1(h.aqi.bias) + ', korelasi r ' + f1(h.aqi.r),
    '  kategori sama ' + Math.round(h.kategoriSama * 100) + '%, model lebih rendah dari stasiun ' + Math.round(h.modelLebihRendah * 100) + '%', '');
  if (h.pm25) L.push('PM2.5 (µg/m³), ' + h.pm25.n + ' pasang',
    '  rata-rata stasiun ' + f1(h.pm25.rataStasiun) + ', rata-rata model ' + f1(h.pm25.rataModel),
    '  MAE ' + f1(h.pm25.mae) + ', RMSE ' + f1(h.pm25.rmse) + ', bias ' + f1(h.pm25.bias) + ', korelasi r ' + f1(h.pm25.r), '');
  if (h.n < 48) L.push('Catatan: baru ' + h.n + ' pasang. Kumpulkan sedikitnya 48 pasang (beberapa hari) sebelum menarik kesimpulan.');
  return L.join('\n');
}

/* ---------- baris perintah ---------- */
async function main(argv) {
  const [cmd, ...rest] = argv, opt = {}, pos = [];
  for (let i = 0; i < rest.length; i++) rest[i].startsWith('--') ? opt[rest[i].slice(2)] = rest[++i] : pos.push(rest[i]);
  const token = opt.token || process.env.WAQI_TOKEN, berkas = opt.keluar || path.join(APP, 'data', 'validasi.csv');
  if (cmd === 'hitung') {
    const b = pos[0] || berkas;
    if (!fs.existsSync(b)) throw new Error('berkas tidak ada: ' + b);
    const h = hitung(bacaCSV(fs.readFileSync(b, 'utf8'))); console.log(ringkas(h));
    if (opt.md) { fs.writeFileSync(opt.md, ringkas(h) + '\n'); console.log('\nDitulis ke ' + opt.md); }
    return;
  }
  if (!token) throw new Error('token WAQI belum ada: isi variabel WAQI_TOKEN atau pakai --token');
  if (cmd === 'stasiun') {
    const j = await getJSON(API.waqi + '/v2/map/bounds?latlng=' + [KOTAK[1], KOTAK[0], KOTAK[3], KOTAK[2]].join(',') + '&networks=all&token=' + encodeURIComponent(token));
    if (j.status !== 'ok') throw new Error('WAQI menolak: ' + JSON.stringify(j.data));
    j.data.forEach(s => console.log('uid ' + s.uid + '\t' + (s.station && s.station.name) + '\t(' + s.lat + ', ' + s.lon + ')\tAQI ' + s.aqi));
    return;
  }
  if (cmd === 'ambil') {
    const uid = opt.uid || STASIUN_UTAMA, st = await bacaStasiun(uid, token);
    if (basi(st.waktu, Date.now())) {
      console.log('Dilewati: ' + st.nama + ' (uid ' + uid + ') belum memperbarui data; bacaan terakhir ' + new Date(st.waktu).toISOString() + ', lebih dari ' + MAKS_UMUR_JAM + ' jam lalu.');
      return;
    }
    const m = await bacaModel(st.la, st.lo, st.waktu);
    const ditulis = simpan(berkas, { dicatat_utc: new Date().toISOString(), uid, nama: st.nama, st_waktu: new Date(st.waktu).toISOString(),
      st_aqi: st.aqi, st_pm25: st.pm25 == null ? '' : Math.round(st.pm25 * 10) / 10, om_aqi: m.aqi, om_pm25: m.pm25 == null ? '' : Math.round(m.pm25 * 10) / 10 });
    console.log((ditulis ? 'Dicatat: ' : 'Sudah ada (bacaan stasiun belum berganti): ') + st.nama + ' ' + new Date(st.waktu).toISOString() + ' stasiun AQI ' + st.aqi + ', model AQI ' + m.aqi);
    return;
  }
  console.log('Perintah: stasiun | ambil [--uid N] [--keluar berkas.csv] | hitung [berkas.csv] [--md ringkasan.md]');
}
if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error('GAGAL: ' + e.message); process.exitCode = 1; });
module.exports = { main, bacaStasiun, bacaModel, bacaCSV, barisCSV, simpan, basi, statistik, hitung, ringkas, KOLOM };
