/* Uji alat validasi (terpisah dari 86 uji aplikasi). Jalankan:  node tools/validasi-aqi.test.js
   Memakai respons tiruan, tidak memanggil internet. */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const V = require('./validasi-aqi.js');
let ok = 0; const uji = (n, f) => { try { f(); ok++; console.log('  ok   ' + n); } catch (e) { console.log('  GAGAL ' + n + '\n       ' + e.message); process.exitCode = 1; } };
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'val-')), 'v.csv');
const feed = (aqi, iso, pm) => ({ status: 'ok', data: { idx: 8288, aqi, city: { name: 'BMKG, Pekanbaru', geo: [0.46667, 101.4666] }, time: { iso }, iaqi: { pm25: { v: pm } } } });
const fakeFetch = body => async () => ({ ok: true, json: async () => body });

(async () => {
  console.log('Uji alat validasi AQI');
  uji('statistik: MAE, RMSE, bias, korelasi', () => {
    const s = V.statistik([[50, 60], [100, 90], [150, 150]]);      // selisih +10, -10, 0
    assert.strictEqual(s.n, 3); assert.ok(Math.abs(s.mae - 20 / 3) < 1e-9); assert.ok(Math.abs(s.rmse - Math.sqrt(200 / 3)) < 1e-9);
    assert.ok(Math.abs(s.bias) < 1e-9); assert.ok(s.r > 0.98 && s.r <= 1);
    assert.strictEqual(V.statistik([]), null);
    assert.strictEqual(V.statistik([[10, 5], [10, 7]]).r, null);   // stasiun tidak bervariasi: korelasi tidak terdefinisi
  });
  uji('basi: bacaan stasiun lebih tua dari 36 jam dilewati, yang segar tidak', () => {
    const t = Date.parse('2026-12-02T12:00:00Z');
    assert.strictEqual(V.basi(Date.parse('2026-11-20T21:00:00Z'), t), true);   // stasiun BMKG Pekanbaru terakhir melapor 20 Nov
    assert.strictEqual(V.basi(Date.parse('2026-12-02T10:00:00Z'), t), false);
    assert.strictEqual(V.basi(t - 36 * 3600e3 - 1, t), true); assert.strictEqual(V.basi(t - 36 * 3600e3, t), false);
  });
  uji('CSV: nama bertanda koma dan kutip dibaca kembali utuh', () => {
    const b = { dicatat_utc: 'x', uid: 1, nama: 'BMKG, "Pekanbaru"', st_waktu: 't', st_aqi: 5, st_pm25: '', om_aqi: 6, om_pm25: '' };
    const r = V.bacaCSV(V.KOLOM.join(',') + '\n' + V.barisCSV(b) + '\n');
    assert.strictEqual(r.length, 1); assert.strictEqual(r[0].nama, 'BMKG, "Pekanbaru"'); assert.strictEqual(r[0].st_pm25, '');
  });
  uji('simpan: bacaan stasiun yang sama tidak dicatat dua kali', () => {
    const f = tmp(), b = { dicatat_utc: 'a', uid: 8288, nama: 'X', st_waktu: '2026-12-02T08:00:00.000Z', st_aqi: 60, st_pm25: 15, om_aqi: 70, om_pm25: 20 };
    assert.strictEqual(V.simpan(f, b), true); assert.strictEqual(V.simpan(f, Object.assign({}, b, { dicatat_utc: 'b' })), false);
    assert.strictEqual(V.simpan(f, Object.assign({}, b, { st_waktu: '2026-12-02T09:00:00.000Z' })), true);
    assert.strictEqual(V.bacaCSV(fs.readFileSync(f, 'utf8')).length, 2);
  });
  uji('hitung: kategori sama, model lebih rendah, duplikat dibuang, baris kosong diabaikan', () => {
    const r = [['2026-12-02T01:00:00Z', 40, 45], ['2026-12-02T02:00:00Z', 120, 80], ['2026-12-02T02:00:00Z', 120, 80], ['2026-12-02T03:00:00Z', 70, 90], ['2026-12-02T04:00:00Z', '', 90]]
      .map(([t, s, m]) => ({ uid: '1', nama: 'S', st_waktu: t, st_aqi: s, st_pm25: '', om_aqi: m, om_pm25: '' }));
    const h = V.hitung(r);
    assert.strictEqual(h.n, 3); assert.strictEqual(h.aqi.n, 3);
    assert.ok(Math.abs(h.kategoriSama - 2 / 3) < 1e-9);          // 40/45 sama (Baik), 70/90 sama (Sedang), 120/80 beda
    assert.ok(Math.abs(h.modelLebihRendah - 1 / 3) < 1e-9); assert.strictEqual(h.pm25, null);
    assert.match(V.ringkas(h), /baru 3 pasang/);
  });
  uji('ringkas: pesan jelas bila belum ada data', () => assert.match(V.ringkas(V.hitung([])), /Belum ada pasangan data/));
  await (async () => {
    try {
      const st = await V.bacaStasiun(8288, 'T', fakeFetch(feed(120, '2026-12-02T15:00:00+07:00', 120)));
      assert.strictEqual(st.aqi, 120); assert.strictEqual(st.waktu, Date.parse('2026-12-02T08:00:00Z')); assert.ok(st.pm25 > 40 && st.pm25 < 45);   // sub-indeks 120 ≈ 40,5 µg/m³ (tabel EPA 2012)
      await assert.rejects(V.bacaStasiun(1, 'T', fakeFetch({ status: 'error', data: 'Invalid key' })), /menolak/);
      await assert.rejects(V.bacaStasiun(1, 'T', fakeFetch(feed(900, '2026-12-02T15:00:00+07:00', 10))), /tidak valid/);
      ok++; console.log('  ok   bacaStasiun: waktu ke UTC, PM2.5 dari sub-indeks, token ditolak, angka di luar 0-500 ditolak');
    } catch (e) { console.log('  GAGAL bacaStasiun\n       ' + e.message); process.exitCode = 1; }
    try {
      const jam = [], a = [], p = []; for (let k = 0; k < 72; k++) { jam.push(new Date(Date.UTC(2026, 11, 1, 0) + k * 3600e3).toISOString().slice(0, 13) + ':00'); a.push(50 + k); p.push(10 + k / 2); }
      const m = await V.bacaModel(0.46, 101.46, Date.parse('2026-12-02T08:30:00Z'), fakeFetch({ hourly: { time: jam, us_aqi: a, pm2_5: p } }));
      assert.strictEqual(m.aqi, 50 + 32);            // jam 2026-12-02T08:00 = indeks 32 (24 + 8)
      await assert.rejects(V.bacaModel(0, 0, Date.parse('2027-01-01T00:00:00Z'), fakeFetch({ hourly: { time: jam, us_aqi: a, pm2_5: p } })), /belum punya nilai/);
      ok++; console.log('  ok   bacaModel: memilih jam yang sama dengan bacaan stasiun, menolak jam yang tidak ada');
    } catch (e) { console.log('  GAGAL bacaModel\n       ' + e.message); process.exitCode = 1; }
  })();
  console.log('\n' + ok + ' uji lulus' + (process.exitCode ? ' (ADA YANG GAGAL)' : ''));
})();
