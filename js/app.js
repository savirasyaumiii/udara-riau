/* ==========================================================================
   app.js - pengendali: keadaan aplikasi, tampilan empat halaman, interaksi
   Bergantung pada kunci.js, data.js, logic.js, api.js, svg.js (dimuat lebih dulu).
   Alur: loadAll() -> D (data 12 wilayah) -> render() -> HTML halaman aktif.
   Pelengkap dimuat terpisah: loadCuaca() -> B (cuaca Open-Meteo), loadBMKG() -> K (cuaca BMKG, pembanding), loadApi() -> A (titik panas),
   loadUkur() -> U (hasil ukur stasiun, hanya bila token WAQI diisi).
   Status data (mode): 'loading' | 'live' | 'off' | 'sim'
   ========================================================================== */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const BULAN = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

  /* ---------- keadaan ----------
     S = pengaturan (D4), C = catatan pengguna (D3). Keduanya hanya disimpan di localStorage. */
  const PENG_KEY = 'udarariau-pengaturan', CAT_KEY = 'udarariau-catatan';
  const S = { city: 0, pf: 'umum', fs: 100, theme: null, act: 1, tab: 'hari' };
  const C = { diary: [], chk: {} };

  function baca(key) { try { return JSON.parse(localStorage.getItem(key) || 'null') || {}; } catch (e) { return {}; } }
  function tulis(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* abaikan */ } }
  const simpanPeng = () => tulis(PENG_KEY, { city: S.city, pf: S.pf, fs: S.fs, theme: S.theme, act: S.act });
  const simpanCat = () => tulis(CAT_KEY, C);

  (function muatKeadaan() {
    const p = baca(PENG_KEY), c = baca(CAT_KEY);
    if (WILAYAH[p.city]) S.city = p.city;
    if (PROFIL.some(x => x.kode === p.pf)) S.pf = p.pf;
    if (KEGIATAN[p.act]) S.act = p.act;
    if (typeof p.fs === 'number' && p.fs >= 90 && p.fs <= 150) S.fs = p.fs;
    if (p.theme === 'light' || p.theme === 'dark') S.theme = p.theme;
    if (Array.isArray(c.diary)) C.diary = c.diary.filter(x => x && typeof x.d === 'string' && Array.isArray(x.sy));
    if (c.chk && typeof c.chk === 'object') C.chk = c.chk;
    const h = location.hash.slice(1);
    if (TAB.some(t => t.kode === h)) S.tab = h;
  })();

  let mode = 'loading', D = [], stale = false, simv = 120, dsel = null, loadId = 0, lastLoad = 0;
  /* Cuaca utama (Open-Meteo, pelengkap, dimuat terpisah dari data udara). bmode: 'loading' | 'live' | 'old' | 'off' */
  let B = [], bmode = 'loading', bAt = 0, bBusy = false;
  /* Cuaca BMKG sebagai pembanding. K = hasil parseBMKG per wilayah. kmode seperti bmode */
  let K = [], kmode = 'loading', kAt = 0, kBusy = false;
  /* Titik panas satelit (NASA GIBS). A = {T, petak} atau null. amode: 'loading' | 'live' | 'old' | 'off' */
  let A = null, amode = 'loading', aAt = 0, aBusy = false;
  /* Hasil ukur stasiun (WAQI). U = {st, peta} atau null.
     umode: 'none' (token kosong, fitur disembunyikan) | 'loading' | 'live' | 'old' | 'off' | 'salah' (token ditolak) */
  let U = null, umode = adaTokenWAQI() ? 'loading' : 'none', uAt = 0, uBusy = false;
  /* Halaman Cuaca. HR = hasil parseHarian per wilayah (Open-Meteo; dimuat saat halaman Cuaca
     pertama dibuka). hmode: 'idle' | 'loading' | 'live' | 'old' | 'off'.
     PW[i] = {D (hasil parsePOWER), at, lama} curah hujan harian NASA POWER wilayah i. */
  let HR = [], hmode = 'idle', hAt = 0, hBusy = false;
  const PW = {}, pBusy = {}, pGagal = {};
  /* Galeri peta BMKG: satMuat = benar setelah pengguna mengetuk "Muat animasi satelit";
     petaDimuat = indeks peta yang sudah selesai diunduh (langsung dipasang lagi dari cache saat halaman digambar ulang);
     pemuat[k] = gambar di luar halaman yang mengunduh peta k. Unduhan tetap berjalan walau galeri digambar ulang
     (misalnya data baru tiba), jadi satu peta hanya diminta sekali per alamat. */
  let satMuat = false;
  const petaDimuat = new Set(), pemuat = {};
  /* petaGagal[k] = alamat peta k yang gagal dimuat; tidak dicoba lagi sampai alamatnya berganti (tiap jam),
     agar halaman yang digambar ulang tidak terus meminta gambar yang sedang tidak tersedia */
  const petaGagal = {};
  /* anim = benar bila tampilan berikutnya perlu animasi masuk (ganti halaman atau data baru tiba) */
  let anim = true;
  /* Animasi adegan kartu keputusan dijeda (kelas .jeda) selama kartunya di luar layar, agar hemat baterai */
  const ioSky = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => e.target.classList.toggle('jeda', !e.isIntersecting))) : null;

  /* ---------- util ---------- */
  const kat = a => KATEGORI[kategoriIdx(a)];
  const profil = () => PROFIL.find(x => x.kode === S.pf) || PROFIL[0];
  const hariIni = () => wibStamp(Date.now()).slice(0, 10);
  const lencana = c => '<span class="lcn" style="background:' + c.c1 + ';color:' + c.fg + '">' + c.n + '</span>';

  const fmtT = (H, k) => dayLabel(H[k].t, H[0].t) + ' ' + H[k].t.slice(11, 13) + '.00';

  /* Lebar grafik (piksel) menurut tata letak: 'half' = satu dari dua kolom sama lebar,
     'right' = kolom lebar pada halaman Rencana. */
  function lebar(kind) {
    const vw = Math.min(innerWidth, 1080) - 32, wide = innerWidth >= 860, pad = innerWidth <= 380 ? 34 : 42;
    if (!wide) return vw - pad;
    if (kind === 'half') return (vw - 16) / 2 - pad;
    if (kind === 'right') return vw - 360 - 16 - pad;
    return vw - pad;
  }

  /* Pemberitahuan singkat. ms = lama tampil (bawaan 2,6 detik; perubahan penting lebih lama). */
  function toast(t, ms) {
    const e = $('toast'); e.textContent = t; e.classList.add('on');
    clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), ms || 2600);
  }

  /* Skala teks sebenarnya (1 = 16 px). Dibaca dari peramban, bukan dari S.fs, supaya pembesaran teks
     lewat peramban atau pengaturan sistem juga diperhitungkan saat menata nama wilayah pada peta. */
  const skalaTeks = () => (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16;

  const tglPendek = d => +d.slice(8, 10) + ' ' + BULAN[+d.slice(5, 7) - 1];

  function isDark() {
    const t = document.documentElement.getAttribute('data-theme');
    return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function applyFs() { document.documentElement.style.fontSize = S.fs + '%'; $('fv').textContent = S.fs + '%'; }
  function applyTheme() {
    if (S.theme) document.documentElement.setAttribute('data-theme', S.theme);
    $('th-l').setAttribute('aria-pressed', !isDark());
    $('th-d').setAttribute('aria-pressed', isDark());
  }

  /* ---------- memuat data ---------- */
  function simAll() { D = buatSimulasi(Date.now(), simv); }

  /* diam = pembaruan otomatis di latar: tampilan lama tetap terlihat selama memuat (tanpa kerangka
     memuat dan tanpa animasi), lalu diberi tahu bila angka wilayah terpilih berubah. */
  async function loadAll(force, diam) {
    const id = ++loadId;
    const nowH = () => wibHour(Date.now());
    const a0 = mode === 'live' && D[S.city] ? D[S.city].aqi : null;
    if (!force) {
      const c = bacaCache();
      if (c && Date.now() - c.t < CACHE_SEGAR) {
        const d = c.D.map(e => trimFrom(e, nowH()));
        if (d.some(Boolean)) { D = d; mode = 'live'; stale = false; lastLoad = c.t; render(); if (diam) beritaUbah(a0); return; }
      }
    }
    if (!diam) { mode = 'loading'; render(); }
    const res = await ambilSemua(WILAYAH);
    if (id !== loadId) return;               // sudah ada permintaan yang lebih baru, atau simulasi dinyalakan
    if (res.some(Boolean)) {
      D = res; mode = 'live'; stale = false; lastLoad = Date.now(); tulisCache(res);
    } else {
      const c = bacaCache();
      const lama = c && Date.now() - c.t < CACHE_LAMA ? c.D.map(e => trimFrom(e, nowH())) : null;
      if (lama && lama.some(Boolean)) { D = lama; mode = 'live'; stale = true; }
      else { D = []; mode = 'off'; }
    }
    anim = !diam; render();
    if (diam && !stale) beritaUbah(a0);
  }

  /* Pemberitahuan setelah pembaruan otomatis bila AQI wilayah terpilih berubah (a0 = AQI sebelumnya) */
  function beritaUbah(a0) {
    const d = D[S.city], w = WILAYAH[S.city];
    if (a0 == null || !d || d.aqi === a0) return;
    const k0 = kategoriIdx(a0), k1 = kategoriIdx(d.aqi);
    if (k1 !== k0) toast('Kategori berubah: ' + w.s + ' kini ' + KATEGORI[k1].n + ' (AQI ' + a0 + ' → ' + d.aqi + ')', 8000);
    else toast('Data diperbarui: AQI ' + w.s + ' ' + a0 + ' → ' + d.aqi);
  }

  /* Prakiraan cuaca utama (Open-Meteo). force = tombol muat ulang: tetap memakai cache bila
     umurnya di bawah 10 menit karena prakiraan hanya diperbarui tiap jam. */
  async function loadCuaca(force) {
    if (bBusy) return;
    const c = bacaOM(), umur = c ? Date.now() - c.t : Infinity;
    if (c && umur < (force ? 10 * 60 * 1000 : OM_SEGAR)) { B = c.D; bmode = 'live'; bAt = c.t; render(); return; }
    bBusy = true;
    if (!B.some(Boolean)) { bmode = 'loading'; render(); }
    let r = null;
    try { r = await ambilCuacaOM(WILAYAH); } catch (e) { r = null; }
    bBusy = false;
    if (r && r.some(Boolean)) { B = r; bmode = 'live'; bAt = Date.now(); tulisOM(r); }
    else if (c && umur < OM_LAMA) { B = c.D; bmode = 'old'; bAt = c.t; }
    else if (!B.some(Boolean)) { B = []; bmode = 'off'; }
    render();
  }

  /* Prakiraan cuaca BMKG (pembanding). force = tombol muat ulang: tetap memakai cache bila
     umurnya di bawah 10 menit agar tidak melewati batas permintaan BMKG. */
  async function loadBMKG(force) {
    if (kBusy) return;
    const c = bacaBMKG(), umur = c ? Date.now() - c.t : Infinity;
    if (c && umur < (force ? 10 * 60 * 1000 : BMKG_SEGAR)) { K = c.D; kmode = 'live'; kAt = c.t; render(); return; }
    kBusy = true;
    if (!K.some(Boolean)) { kmode = 'loading'; render(); }
    const r = await ambilBMKG(WILAYAH);
    kBusy = false;
    if (r.some(Boolean)) { K = r; kmode = 'live'; kAt = Date.now(); tulisBMKG(r); }
    else if (c && umur < BMKG_LAMA) { K = c.D; kmode = 'old'; kAt = c.t; }
    else if (!K.some(Boolean)) { K = []; kmode = 'off'; }
    render();
  }

  /* Titik panas satelit. force = tombol muat ulang: tetap memakai cache bila umurnya di bawah
     10 menit, karena data satelit hanya bertambah beberapa kali sehari. */
  async function loadApi(force) {
    if (aBusy) return;
    const c = bacaApi(), umur = c ? Date.now() - c.t : Infinity;
    if (c && umur < (force ? 10 * 60 * 1000 : API_SEGAR)) { A = c.D; amode = 'live'; aAt = c.t; render(); return; }
    aBusy = true;
    if (!A) { amode = 'loading'; render(); }
    const h0 = A ? huluKini() : null;
    let r = null;
    try { r = await ambilTitikApi(Date.now()); } catch (e) { r = null; }
    aBusy = false;
    if (r) {
      A = r; amode = 'live'; aAt = Date.now(); tulisApi(r);
      const h1 = huluKini();
      if (h0 != null && h1 > h0) toast('Titik panas baru di arah datangnya angin ke ' + WILAYAH[S.city].s + ': kini ' + h1 + ' titik. Lihat halaman Se-Riau.', 8000);
    }
    else if (c && umur < API_LAMA) { A = c.D; amode = 'old'; aAt = c.t; }
    else if (!A) amode = 'off';
    render();
  }

  /* Hasil ukur stasiun lewat WAQI. Tidak dijalankan bila token di kunci.js kosong. */
  async function loadUkur(force) {
    if (!adaTokenWAQI()) { umode = 'none'; return; }
    if (uBusy) return;
    const c = bacaWAQI(), umur = c ? Date.now() - c.t : Infinity;
    if (c && !force && umur < WAQI_SEGAR) { U = c.D; umode = 'live'; uAt = c.t; render(); return; }
    uBusy = true;
    if (!U) { umode = 'loading'; render(); }
    let r = null;
    try { r = await ambilWAQI(); } catch (e) { r = null; }
    uBusy = false;
    if (r && r.salah) { U = null; umode = 'salah'; }
    else if (r) { U = r; umode = 'live'; uAt = Date.now(); tulisWAQI(r); }
    else if (c && umur < WAQI_LAMA) { U = c.D; umode = 'old'; uAt = c.t; }
    else if (!U) umode = 'off';
    render();
  }

  /* Prakiraan dan riwayat harian Open-Meteo untuk 12 wilayah (halaman Cuaca) */
  async function loadHarian(force) {
    if (hBusy) return;
    const c = bacaHarian(), umur = c ? Date.now() - c.t : Infinity;
    if (c && !force && umur < HARIAN_SEGAR) { HR = c.D; hmode = 'live'; hAt = c.t; render(); return; }
    hBusy = true;
    if (!HR.some(Boolean)) { hmode = 'loading'; render(); }
    let r = null;
    try { r = await ambilHarian(WILAYAH); } catch (e) { r = null; }
    hBusy = false;
    if (r && r.some(Boolean)) { HR = r; hmode = 'live'; hAt = Date.now(); tulisHarian(r); }
    else if (c && umur < HARIAN_LAMA) { HR = c.D; hmode = 'old'; hAt = c.t; }
    else if (!HR.some(Boolean)) hmode = 'off';
    render();
  }

  /* Curah hujan harian NASA POWER untuk wilayah i (halaman Cuaca) */
  async function loadPOWER(i, force) {
    if (pBusy[i]) return;
    const c = bacaPOWER(i), umur = c ? Date.now() - c.t : Infinity;
    if (c && !force && umur < POWER_SEGAR) { PW[i] = { D: c.D, at: c.t }; render(); return; }
    pBusy[i] = true; pGagal[i] = 0;
    if (!PW[i]) render();
    let r = null;
    try { r = await ambilPOWER(WILAYAH[i], Date.now()); } catch (e) { r = null; }
    pBusy[i] = false;
    if (r) { PW[i] = { D: r, at: Date.now() }; tulisPOWER(i, r); }
    else if (c && umur < POWER_LAMA) PW[i] = { D: c.D, at: c.t, lama: true };
    else if (!PW[i]) pGagal[i] = Date.now();
    render();
  }

  /* Dipanggil setelah halaman Cuaca tampil: muat data yang belum ada. Percobaan yang gagal tidak
     diulang di sini (agar tidak berulang tiap tampilan), melainkan lewat tombol Coba lagi atau
     pembaruan otomatis. */
  function pastikanCuaca() {
    if (S.tab !== 'cuaca') return;
    if (hmode === 'idle') loadHarian();
    if (!PW[S.city] && !pBusy[S.city] && !pGagal[S.city]) loadPOWER(S.city);
  }

  /* Titik panas yang masih dalam JAM_API jam terakhir (data cache bisa memuat yang sudah lewat) */
  function titik() {
    const now = wibStamp(Date.now());
    return A ? A.T.filter(x => umurMenit(x.t, now) <= JAM_API * 60) : [];
  }

  /* Jumlah titik panas di arah datangnya angin untuk wilayah terpilih (0 bila angin lemah/tidak diketahui) */
  function huluKini() {
    const d = D[S.city], w = WILAYAH[S.city];
    if (mode === 'sim' || !d || !d.wind || d.wind.spd < 3) return 0;
    return analisisApi(titik(), w.la, w.lo, d.wind.dir, KM_DEKAT, KM_HULU, SUDUT_HULU).hulu.length;
  }

  /* Stasiun ukur yang diketahui: BMKG Pekanbaru (lengkap dengan PM2.5) lalu stasiun lain dari peta WAQI */
  function stasiun() {
    if (!U || (umode !== 'live' && umode !== 'old')) return [];
    const L = U.st ? [Object.assign({}, U.st, { nama: STASIUN_BMKG.nama, bmkg: true })] : [];
    (U.peta || []).forEach(s => { if (!U.st || s.uid !== U.st.idx) L.push(s); });
    return L;
  }

  /* Waktu lampau 'YYYY-MM-DDTHH:MM' untuk ditampilkan: 'HH.MM' bila hari ini, '18 Okt HH.MM' bila bukan */
  const waktuLalu = (t, now) => (t.slice(0, 10) === now.slice(0, 10) ? '' : tglPendek(t) + ' ') + jam(t);
  const umurTeks = m => m < 60 ? Math.max(0, m) + ' menit lalu' : Math.round(m / 60) + ' jam lalu';

  /* Prakiraan cuaca (Open-Meteo) wilayah i yang paling dekat dengan waktu t (default: sekarang), atau null */
  function cuaca(i, t) {
    const b = B[i];
    if (!b) return null;
    const k = periodeKini(b.J, t || wibStamp(Date.now()));
    return k < 0 ? null : b.J[k];
  }
  /* Prakiraan BMKG (pembanding) untuk wilayah i pada waktu yang sama, atau null */
  function cuacaBMKG(i, t) {
    const b = K[i];
    if (!b) return null;
    const k = periodeKini(b.J, t || wibStamp(Date.now()));
    return k < 0 ? null : b.J[k];
  }

  /* ---------- komponen bersama ---------- */
  function statusData() {
    const el = $('stat'), d = D[S.city] || D.find(Boolean);
    let cls, txt;
    if (mode === 'loading') { cls = 'load'; txt = 'Memuat data…'; }
    else if (mode === 'sim') { cls = 'sim'; txt = 'Simulasi · bukan data nyata'; }
    else if (mode === 'off' || !d) { cls = 'off'; txt = 'Data gagal dimuat'; }
    else if (stale) { cls = 'old'; txt = 'Data lama · diperbarui ' + jam(d.upd) + ' WIB'; }
    else { cls = 'live'; txt = '<i aria-hidden="true"></i>Data langsung · ' + jam(d.upd) + ' WIB'; }
    el.className = 'stat ' + cls; el.innerHTML = txt;

    $('auto').textContent = mode === 'sim' ? 'Dijeda selama mode simulasi.'
      : navigator.onLine === false ? 'Menunggu sambungan internet. Data terakhir tetap ditampilkan.'
      : 'Aktif selama halaman terbuka: data udara diperiksa ulang tiap 15 menit, cuaca (Open-Meteo, dengan BMKG sebagai pembanding) dan titik panas tiap 1 jam, prakiraan harian (halaman Cuaca) tiap 3 jam.' +
        (lastLoad && mode === 'live' ? ' Data udara terakhir diambil ' + jam(wibStamp(lastLoad)) + ' WIB.' : '');

    const b = $('bstat');
    if (bmode === 'loading') { b.className = 'stat bm load'; b.textContent = 'Cuaca Open-Meteo: memuat…'; }
    else if (bmode === 'off') { b.className = 'stat bm off'; b.textContent = 'Cuaca Open-Meteo gagal dimuat'; }
    else { b.className = 'stat bm ' + (bmode === 'old' ? 'old' : 'on'); b.innerHTML = ikon('cloud', 16) + (bmode === 'old' ? 'Cuaca Open-Meteo tersimpan · ' : 'Cuaca Open-Meteo · ') + jam(wibStamp(bAt)) + ' WIB'; }
  }

  /* Cuaca saat ini (Open-Meteo) di kartu keputusan (langit). Tidak tampil pada mode simulasi agar
     data nyata dan data contoh tidak bercampur. */
  function wxHero(i) {
    if (mode === 'sim') return '';
    const x = cuaca(i);
    if (!x) return bmode === 'loading' ? '<div class="wx"><span class="wxc">Memuat cuaca…</span></div>' : '';
    return '<div class="wx"><span class="wxc wxm">' + ikonCuaca(x, 30) + '<span><b>' + x.suhu + '°C</b> ' + esc(x.cuaca) + '</span></span>' +
      (x.hu != null ? '<span class="wxc">' + ikon('drop', 16) + x.hu + '%</span>' : '') +
      (x.ws != null ? '<span class="wxc">' + ikon('wind', 16) + x.ws + ' km/jam' + (x.wd != null ? ' dari ' + compass(x.wd) : '') + '</span>' : '') +
      (x.vis != null ? '<span class="wxc">' + ikon('eye', 16) + 'Jarak pandang ' + x.vis + ' km</span>' : '') + '<span class="wxc wxs">Open-Meteo</span></div>';
  }

  /* Baris pembanding BMKG untuk wilayah i: suhu dan keterangan BMKG pada periode terdekat,
     peringatan "udara kabur/asap" dari BMKG, dan selisih suhu terhadap Open-Meteo. '' bila belum ada. */
  function bandingBMKG(i) {
    if (mode === 'sim') return '';
    const y = cuacaBMKG(i), x = cuaca(i);
    if (!y) return kmode === 'loading' ? '<p class="note">Pembanding BMKG: memuat…</p>' : kmode === 'off' ? '<p class="note">Pembanding BMKG belum bisa dimuat.</p>' : '';
    const now = wibStamp(Date.now()), kk = periodeKini(K[i].J, now), asap = K[i].J.slice(kk, kk + 8).filter(berasap).length;
    const sel = x ? Math.abs(x.suhu - y.suhu) : null;
    return '<p class="note bm-bd"><b>Pembanding BMKG</b> (' + (K[i].kec ? 'Kec. ' + esc(K[i].kec) : esc(WILAYAH[i].s)) + '): ' + y.suhu + '°C, ' + esc(y.cuaca) +
      (y.ws != null ? ', angin ' + y.ws + ' km/jam' + (y.wd != null ? ' dari ' + compass(y.wd) : '') : '') + '.' +
      (sel != null ? ' Selisih suhu dengan Open-Meteo ' + sel + '°C' + (sel >= 3 ? ' (cukup besar; model dan stasiun BMKG tidak selalu sama)' : '') + '.' : '') +
      (asap ? ' <b>BMKG memprakirakan udara kabur atau berasap</b> pada ' + asap + ' dari 8 periode berikutnya.' : '') + '</p>';
  }

  /* Kartu cuaca (Open-Meteo): kondisi sekarang, peringatan kabut, dan 8 prakiraan (24 jam); BMKG sebagai pembanding */
  function kartuBMKG(i) {
    const b = B[i], h2 = '<h2>' + ikon('cloud', 20) + ' Cuaca</h2>';
    const now = wibStamp(Date.now()), k = b ? periodeKini(b.J, now) : -1;
    if (k < 0) {
      if (bmode === 'loading') return '<section class="card bm">' + h2 + '<p class="lead">Memuat prakiraan cuaca…</p><div class="sk3"></div></section>';
      return '<section class="card bm">' + h2 + '<p class="lead">Prakiraan cuaca untuk ' + esc(WILAYAH[i].s) + ' belum bisa dimuat. Data kualitas udara di halaman ini tetap berjalan.</p>' +
        '<button class="btn ghost" data-a="cuaca">' + ikon('refresh', 18) + ' Coba lagi</button></section>';
    }
    const x = b.J[k], depan = b.J.slice(k, k + 8), asap = depan.filter(berasap).length;
    const hujan = depan.filter(y => /hujan|petir/.test(jenisCuaca(y))).length;
    const kini = '<div class="bm-now">' + ikonCuaca(x, 72) + '<div><p class="bm-t">' + x.suhu + '°C</p><p class="bm-d">' + esc(x.cuaca) + '</p>' +
      '<p class="bm-m">' + (x.hu != null ? '<span>' + ikon('drop', 16) + 'Kelembapan ' + x.hu + '%</span>' : '') +
      (x.ws != null ? '<span>' + ikon('wind', 16) + x.ws + ' km/jam' + (x.wd != null ? ' dari ' + compass(x.wd) : '') + '</span>' : '') +
      (x.vis != null ? '<span>' + ikon('eye', 16) + 'Jarak pandang ' + x.vis + ' km</span>' : '') + '</p></div></div>';
    const al = asap
      ? '<div class="vdc wait bm-al"><span class="vi">' + ikon('alert', 22) + '</span><div><b>Model cuaca memprakirakan kabut</b><br>' + asap + ' dari ' + depan.length + ' prakiraan dalam 24 jam ke depan. Waspadai jarak pandang saat berkendara. Model ini tidak memasukkan asap kebakaran, jadi saat berkabut asap jarak pandang sebenarnya bisa lebih pendek.</div></div>'
      : hujan ? '<div class="vdc ok bm-al"><span class="vi">' + ikon('drop', 22) + '</span><div><b>Ada peluang hujan</b><br>' + hujan + ' dari ' + depan.length + ' prakiraan dalam 24 jam ke depan. Hujan biasanya membantu menurunkan kadar asap.</div></div>' : '';
    /* empat kolom; dua kolom bila teks diperbesar jauh agar tidak meluap pada layar sempit */
    const fc = '<ol class="fc' + (skalaTeks() > 1.3 ? ' fc2' : '') + '" aria-label="Prakiraan cuaca per 3 jam">' + depan.map((y, n) =>
      '<li' + (berasap(y) ? ' class="hz"' : '') + '><span class="fc-h">' + (n === 0 ? 'Sekarang' : dayLabel(y.t, now)) + '</span><span class="fc-j">' + jam(y.t) + '</span>' +
      ikonCuaca(y, 34) + '<b>' + y.suhu + '°</b><small>' + esc(y.cuaca) + '</small></li>').join('') + '</ol>';
    return '<section class="card bm">' + h2 + kini + al + fc +
      '<p class="note">Sumber: Open-Meteo (model cuaca global), prakiraan per 3 jam untuk titik data ' + esc(WILAYAH[i].s) + '. ' +
      (bmode === 'old' ? 'Prakiraan tersimpan, diambil ' : 'Diambil ') + jam(wibStamp(bAt)) + ' WIB. Angka AQI tetap dari model Open-Meteo (CAMS); BMKG tidak menerbitkan angka kualitas udara lewat layanan terbuka.</p>' +
      bandingBMKG(i) +
      '<button class="btn ghost" data-tab="cuaca">' + ikon('activity', 18) + ' Grafik cuaca dan iklim</button></section>';
  }

  /* Ringkasan angka: PM2.5 jam ini, tertinggi dan terendah 24 jam, tren 6 jam */
  function kartuRingkas(d) {
    const H = d.H, n = Math.min(24, H.length), H24 = H.slice(0, n);
    const mx = H24.reduce((m, x, k) => x.a > H24[m].a ? k : m, 0), mn = terbaik(H24), tr = trend(H);
    const tile = (ic, lbl, val, sub, c) => '<div class="tile" style="--tc:' + c + '"><small>' + ikon(ic, 16) + lbl + '</small><b>' + val + '</b><span>' + sub + '</span></div>';
    let pmTile = '', pmNote = '';
    if (d.pm != null) {
      const pa = aqiPM25(d.pm), pc = kat(pa);
      pmTile = tile('activity', 'PM2.5 jam ini', d.pm + '<small> µg/m³</small>', 'setara AQI ' + pa + ', ' + pc.s, pc.c1);
      if (kategoriIdx(pa) > kategoriIdx(d.aqi)) {
        pmNote = '<p class="pmn">' + ikon('info', 18) + '<span>Kadar PM2.5 jam ini setara kategori <b>' + pc.n + '</b>, lebih buruk daripada angka AQI utama (' + d.aqi + '). Angka utama memakai rata-rata 24 jam sehingga lebih lambat berubah. Bila asap tampak tebal, ikuti saran untuk kategori yang lebih buruk.</span></p>';
      }
    }
    const trc = tr >= 15 ? '#C93131' : tr <= -15 ? '#1B7F47' : '#5E7180';
    return '<section class="card"><h2>' + ikon('activity', 20) + ' Ringkasan angka</h2><div class="tiles">' + pmTile +
      tile('up', 'Tertinggi 24 jam', H24[mx].a, fmtT(H, mx) + ', ' + kat(H24[mx].a).s, kat(H24[mx].a).c1) +
      tile('down', 'Terendah 24 jam', H24[mn].a, fmtT(H, mn) + ', ' + kat(H24[mn].a).s, kat(H24[mn].a).c1) +
      tile('clock', 'Tren 6 jam', (tr > 0 ? '+' : '') + tr, tr >= 15 ? 'cenderung memburuk' : tr <= -15 ? 'cenderung membaik' : 'relatif stabil', trc) +
      '</div>' + pmNote + '</section>';
  }

  /* Hasil UKUR stasiun terdekat (WAQI) sebagai pembanding angka model. Tidak tampil bila token
     kosong atau pada mode simulasi, agar data nyata dan data contoh tidak bercampur. */
  function kartuUkur(i, d) {
    if (umode === 'none' || mode === 'sim') return '';
    const w = WILAYAH[i], h2 = '<h2>' + ikon('activity', 20) + ' Hasil ukur stasiun</h2>', kartu = isi => '<section class="card ukur">' + h2 + isi + '</section>';
    if (umode === 'loading') return kartu('<p class="lead">Memuat hasil ukur stasiun…</p><div class="sk3"></div>');
    if (umode === 'salah') return kartu('<p class="lead">Token WAQI di js/kunci.js ditolak, jadi hasil ukur stasiun tidak dapat dimuat. Periksa kembali token dari aqicn.org.</p>');
    if (umode === 'off' || !U) return kartu('<p class="lead">Hasil ukur stasiun belum bisa dimuat. Angka model di halaman ini tetap berjalan.</p>' +
      '<button class="btn ghost" data-a="ukur">' + ikon('refresh', 18) + ' Coba lagi</button>');
    const n = pilihStasiun(stasiun(), w.la, w.lo, KM_STASIUN), now = wibStamp(Date.now());
    if (!n) return kartu('<p class="lead">Belum ada stasiun ukur di sekitar Riau yang melaporkan data saat ini.</p>');
    const s = n.s, nama = esc(s.nama || 'Stasiun ukur');
    if (n.km > KM_STASIUN) return kartu('<p class="lead">Belum ada stasiun ukur dalam ' + KM_STASIUN + ' km dari titik data ' + esc(w.s) + '. Stasiun terdekat: <b>' + nama + '</b> (± ' + n.km + ' km), jadi angkanya belum mewakili wilayah ini.</p>');

    const umur = s.t ? umurMenit(s.t, now) : null, basi = umur == null || umur > 180, ks = kat(s.aqi);
    let top;
    if (s.pm != null) {
      const v = ispuPM25(s.pm), ik = ISPU_KAT[ispuIdx(v)];
      top = '<div class="uk"><div class="uk-v"><small>PM2.5 terukur</small><b>' + s.pm + '<small> µg/m³</small></b></div>' +
        '<div class="uk-v"><small>Perkiraan ISPU</small><b>' + v + '</b>' + lencana(ik) + '</div></div>';
    } else {
      top = '<div class="uk"><div class="uk-v"><small>AQI stasiun</small><b>' + s.aqi + '</b>' + lencana(ks) + '</div></div>';
    }
    const banding = '<p>AQI stasiun <b>' + s.aqi + '</b> (' + ks.n + '). Model Open-Meteo untuk titik data ' + esc(w.s) + ': <b>' + d.aqi + '</b> (' + kat(d.aqi).n + ').</p>';
    const al = basi
      ? '<div class="vdc wait"><span class="vi">' + ikon('clock', 22) + '</span><div><b>Stasiun belum memperbarui data</b><br>Data terakhir ' + (s.t ? waktuLalu(s.t, now) + ' WIB' : 'tidak diketahui waktunya') + ', jadi mungkin sudah tidak menggambarkan keadaan sekarang.</div></div>'
      : kategoriIdx(s.aqi) > kategoriIdx(d.aqi)
        ? '<p class="pmn">' + ikon('info', 18) + '<span>Hasil ukur lebih buruk daripada angka model. Angka model adalah perkiraan rata-rata 24 jam untuk petak sekitar 45 km, sedangkan hasil ukur adalah keadaan jam ini di satu titik. Bila asap tampak tebal, ikuti saran untuk kategori yang lebih buruk.</span></p>' : '';
    return kartu(top + banding + al +
      '<p class="note"><b>' + nama + '</b>, ± ' + n.km + ' km dari titik data' + (s.t ? ', diukur ' + waktuLalu(s.t, now) + ' WIB (' + umurTeks(umur) + ')' : '') + '. ' +
      (s.bmkg ? 'Sumber: alat ukur PM2.5 BMKG, diteruskan World Air Quality Index Project (waqi.info); <a href="' + STASIUN_BMKG.url + '" target="_blank" rel="noopener">halaman BMKG</a>. ISPU dihitung dari PM2.5 jam ini menurut Permen LHK No. 14/2020 sebagai perkiraan, bukan ISPU resmi.'
              : 'Sumber: World Air Quality Index Project (waqi.info). Stasiun ini hanya melaporkan AQI polutan dominan, jadi ISPU tidak dihitung.') +
      (n.banding ? ' Pembanding: ' + (n.banding.s.pm != null ? 'alat ukur PM2.5 BMKG mencatat <b>' + n.banding.s.pm + ' µg/m³</b> (AQI ' + n.banding.s.aqi + ')' : 'alat BMKG mencatat AQI <b>' + n.banding.s.aqi + '</b>') + ', ± ' + n.banding.km + ' km dari titik data' + (n.banding.s.t ? ', diukur ' + waktuLalu(n.banding.s.t, now) + ' WIB' : '') + '.' : '') +
      (umode === 'old' ? ' Data tersimpan, diambil ' + jam(wibStamp(uAt)) + ' WIB.' : '') + '</p>');
  }

  /* Ringkasan hasil ukur untuk dibacakan, atau '' */
  function suaraUkur(i) {
    if (mode === 'sim' || !U) return '';
    const n = pilihStasiun(stasiun(), WILAYAH[i].la, WILAYAH[i].lo, KM_STASIUN);
    if (!n || n.km > KM_STASIUN || n.s.pm == null || !n.s.t || umurMenit(n.s.t, wibStamp(Date.now())) > 180) return '';
    const v = ispuPM25(n.s.pm);
    return ' Hasil ukur stasiun ' + n.s.nama + ': PM2.5 ' + n.s.pm + ' mikrogram per meter kubik, perkiraan ISPU ' + v + ', ' + ISPU_KAT[ispuIdx(v)].n + '.';
  }

  function empty() {
    return '<section class="card empty"><div class="eico">' + ikon('cloud', 34) + '</div>' +
      '<h2>Data udara belum bisa dimuat</h2>' +
      '<p class="lead">Halaman tidak dapat mengambil data saat ini, atau sambungan internet terputus. Tidak ada angka yang ditampilkan agar tidak menyesatkan. Untuk keputusan penting, ikuti pengumuman BPBD, pemerintah daerah, dan BMKG.</p>' +
      '<div class="rowbtn"><button class="btn" data-a="refresh">' + ikon('refresh', 18) + ' Coba lagi</button><button class="btn ghost" data-a="simon">Lihat demo simulasi</button></div></section>';
  }

  function skeleton(i) {
    return '<section class="sky load" aria-busy="true"><div class="sky-txt"><p class="where">' + ikon('pin', 18) + ' ' + esc(WILAYAH[i].n) + '</p><div class="sk1"></div><div class="sk2"></div><p class="trend">Memuat kualitas udara 12 wilayah Riau…</p></div><div class="sky-gap"></div></section>';
  }

  function tabelJam(H) {
    return '<details class="tbl"><summary>Tabel AQI per jam</summary><div class="tblw"><table><thead><tr><th scope="col">Jam</th><th scope="col">AQI</th><th scope="col">Kategori</th></tr></thead><tbody>' +
      H.map((x, k) => '<tr><td>' + fmtT(H, k) + '</td><td>' + x.a + '</td><td>' + kat(x.a).s + '</td></tr>').join('') + '</tbody></table></div></details>';
  }

  /* ---------- halaman 1: Hari ini ---------- */
  /* Angin untuk animasi kartu keputusan: angin prakiraan cuaca yang tertulis di kartu, atau angin model udara bila belum ada */
  const anginAdegan = (i, d) => { const x = mode === 'sim' ? null : cuaca(i); return x && x.ws != null && x.wd != null ? { spd: x.ws, dir: x.wd } : d.wind; };
  function viewHari() {
    const i = S.city, d = D[i];
    if (mode === 'loading') return skeleton(i);
    if (!d) return empty();
    const w = WILAYAH[i], r = tentukanSaran(d.aqi, S.pf), c = KATEGORI[r.i], p = profil(), H = d.H, best = terbaik(H);

    const hero = '<section class="sky" style="--z:' + c.z + ';--m:' + c.m + ';--h:' + c.h + '" aria-labelledby="hv"><div class="sky-txt">' +
      '<p class="where">' + ikon('pin', 18) + ' ' + esc(w.n) + '</p>' +
      '<h2 class="verdict" id="hv">' + r.kalimat + '</h2>' +
      '<div class="aq"><b>' + d.aqi + '</b><span class="aqt"><small>US AQI</small>' + lencana(c) + '</span>' + skalaAQI(d.aqi) + '</div>' +
      '<p class="trend">' + trendText(trend(H)) + (w.ik ? ' Titik data: ' + esc(w.ik) + '.' : '') + (r.diperketat ? ' Saran diperketat untuk kelompok: ' + esc(p.label) + '.' : '') + '</p>' +
      wxHero(i) + '</div>' + adegan(r.i, anginAdegan(i, d)) + '</section>';

    const kel = '<section class="card"><h2 id="pfl">Kelompok pengguna</h2>' +
      '<div class="chips" role="group" aria-labelledby="pfl">' + PROFIL.map(x => '<button class="chip" data-p="' + x.kode + '" aria-pressed="' + (x.kode === S.pf) + '">' + x.label + '</button>').join('') + '</div></section>';

    const row = (ic, t, tx, cls) => '<li><span class="ico ' + (cls || '') + '">' + ikon(ic, 20) + '</span><div><b>' + t + '</b>' + tx + '</div></li>';
    const adv = '<section class="card"><h2>Saran tindakan</h2><ul class="adv">' +
      ASPEK.map((a, k) => row(a[2], a[1], r.saran[k])).join('') +
      (r.tambahan ? row('info', 'Khusus ' + esc(p.label), r.tambahan, 'tbh') : '') + '</ul>' +
      '<button class="btn" data-a="spk">' + ikon('vol', 18) + ' Dengarkan saran</button></section>';

    const ch = '<section class="card"><h2>' + ikon('clock', 20) + ' AQI 48 jam ke depan</h2>' +
      '<p class="lead"><b>Jam terbaik: ' + fmtT(H, best) + '</b> (AQI ' + H[best].a + ', ' + kat(H[best].a).n + ')</p>' +
      grafik('hari', H, { w: lebar('half'), best, label: 'Grafik perkiraan AQI 48 jam ke depan. Terendah ' + fmtT(H, best) + ' dengan nilai ' + H[best].a + '.' }) +
      legenda() + '<p class="note">Geser jari atau kursor di atas grafik untuk melihat angka tiap jam.</p>' + tabelJam(H) + '</section>';

    return hero + '<div class="cols"><div class="stack">' + kel + adv + kartuBMKG(i) + '</div><div class="stack">' + kartuRingkas(d) + kartuUkur(i, d) + ch + '</div></div>';
  }

  /* ---------- halaman 2: Cuaca (cuaca 3 hari, prakiraan 14 hari, kekeringan, iklim) ---------- */
  const bulanIni = () => +hariIni().slice(5, 7) - 1;
  const tabelData = (judul, kepala, baris) => '<details class="tbl"><summary>' + judul + '</summary><div class="tblw"><table><thead><tr>' +
    kepala.map(k => '<th scope="col">' + k + '</th>').join('') + '</tr></thead><tbody>' + baris.map(r => '<tr>' + r.map(v => '<td>' + v + '</td>').join('') + '</tr>').join('') + '</tbody></table></div></details>';

  /* Galeri peta resmi BMKG, seperti bagian "Visualisasi Cuaca dan Iklim" di bmkg.go.id.
     Parameter v berganti tiap jam agar gambar yang diperbarui BMKG tidak tertahan cache peramban. */
  const urlPeta = p => p.src + '?v=' + wibHour(Date.now()).replace(/\D/g, '').slice(0, 10);
  const ukuranPeta = p => p.kb >= 1000 ? String(Math.round(p.kb / 100) / 10).replace('.', ',') + ' MB' : p.kb + ' KB';
  function kartuGaleri() {
    const isi = PETA_BMKG.map((p, k) => {
      const gb = petaGagal[k] === urlPeta(p)
        ? '<button class="gk-img gagal" data-peta="' + k + '" aria-label="Peta ' + esc(p.judul) + ' belum bisa dimuat"></button>'
        : p.ketuk && !satMuat
        ? '<button class="gk-img gk-muat" data-a="satelit"><span>' + ikon('cloud', 30) + '<b>Muat animasi ' + esc(p.judul.toLowerCase()) + '</b><small>± ' + ukuranPeta(p) + '; tidak dimuat otomatis agar hemat data</small></span></button>'
        : '<button class="gk-img" data-peta="' + k + '" aria-label="Perbesar peta ' + esc(p.judul) + '"><img class="pbmkg" ' + (petaDimuat.has(k) ? 'src' : 'data-src') + '="' + urlPeta(p) + '" alt="Peta BMKG: ' + esc(p.judul) + '" decoding="async">' +
          '<span class="gk-zoom" aria-hidden="true">' + ikon('zoom', 18) + '</span></button>';
      return '<li class="gk"><figure>' + gb + '<figcaption><b>' + esc(p.judul) + '</b><span>' + esc(p.ket) + '</span></figcaption></figure></li>';
    }).join('');
    return '<section class="card gal" aria-labelledby="h-gal"><div class="gal-h"><h2 id="h-gal">' + ikon('map', 20) + ' Visualisasi cuaca dan iklim dari BMKG</h2>' +
      '<div class="gal-nav"><button class="ib" data-a="gal-" aria-label="Peta sebelumnya">' + ikon('left', 20) + '</button><button class="ib" data-a="gal+" aria-label="Peta berikutnya">' + ikon('right', 20) + '</button></div></div>' +
      '<p class="lead">Peta resmi BMKG untuk seluruh Indonesia. Riau berada di bagian tengah Pulau Sumatra, di sekitar garis khatulistiwa (0–2° LU, 100–104° BT). Ketuk peta untuk memperbesar.</p>' +
      '<ul class="galeri" tabindex="0" aria-label="Galeri peta BMKG; geser ke samping untuk peta lainnya">' + isi + '</ul>' +
      '<p class="note">Sumber: BMKG. Gambar dimuat langsung dari server BMKG (dataweb.bmkg.go.id) dan diperbarui oleh BMKG, jadi isinya di luar kendali web ini. Peta dimuat saat terlihat; citra satelit hanya setelah diketuk.</p></section>';
  }

  /* Peta baru dimuat saat kartunya hampir terlihat di dalam galeri. loading="lazy" bawaan peramban
     tidak dipakai karena pada galeri yang digeser ke samping peramban memuat semua peta sekaligus
     (sekitar 2,6 MB). Dipanggil setiap kali halaman Cuaca digambar. Unduhan lewat pemuat[k]; gambar di
     halaman yang sedang tampil saat unduhan selesai (bisa jadi elemen baru) yang diberi alamatnya. */
  function amatiGaleri() {
    const g = document.querySelector('.galeri'), belum = g ? [...g.querySelectorAll('img[data-src]')] : [];
    const muat = i => {
      const k = +i.parentNode.dataset.peta, url = i.dataset.src;
      i.removeAttribute('data-src');
      if (pemuat[k] && pemuat[k].src === url) return;   // sudah sedang diunduh
      const im = pemuat[k] = new Image(), kini = () => document.querySelector('.gk-img[data-peta="' + k + '"]');
      im.onload = () => { petaDimuat.add(k); const b = kini(), x = b && b.querySelector('img.pbmkg'); if (x && !x.getAttribute('src')) x.src = url; };
      im.onerror = () => { petaGagal[k] = url; const b = kini(); if (b) b.classList.add('gagal'); };
      im.src = url;
    };
    if (!belum.length) return;
    if (!('IntersectionObserver' in window)) { belum.forEach(muat); return; }
    const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { muat(e.target); io.unobserve(e.target); } }), { root: g, rootMargin: '0px 30% 0px 30%' });
    belum.forEach(i => io.observe(i));
  }

  /* Peta diperbesar di jendela dialog (#lb di index.html) */
  function bukaPeta(k) {
    const p = PETA_BMKG[k], d = $('lb'), img = $('lb-img');
    $('lb-j').textContent = p.judul;
    img.classList.remove('z'); img.alt = 'Peta BMKG: ' + p.judul; img.src = urlPeta(p);
    $('lb-k').innerHTML = esc(p.ket) + '. Sumber: BMKG. Ketuk peta untuk memperbesar atau memperkecil. <a href="' + p.src + '" target="_blank" rel="noopener">Buka gambar asli di BMKG</a>';
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  function tutupPeta() { const d = $('lb'); if (d.close) d.close(); else d.removeAttribute('open'); }

  /* Prakiraan cuaca (Open-Meteo) per 3 jam selama 3 hari (24 periode), dengan ringkasan pembanding BMKG */
  function kartuCuaca3(i) {
    const h2 = '<h2>' + ikon('cloud', 20) + ' Cuaca 3 hari</h2>', b = B[i], now = wibStamp(Date.now()), k = b ? periodeKini(b.J, now) : -1;
    if (k < 0) {
      if (bmode === 'loading') return '<section class="card">' + h2 + '<p class="lead">Memuat prakiraan cuaca…</p><div class="sk3"></div></section>';
      return '<section class="card">' + h2 + '<p class="lead">Prakiraan cuaca untuk ' + esc(WILAYAH[i].s) + ' belum bisa dimuat.</p><button class="btn ghost" data-a="cuaca">' + ikon('refresh', 18) + ' Coba lagi</button></section>';
    }
    const J = b.J.slice(k, k + 24), su = J.map(x => x.suhu), tot = Math.round(J.reduce((s, x) => s + (+x.tp || 0), 0) * 10) / 10;
    const label = 'Prakiraan cuaca ' + J.length + ' periode tiga jam: suhu ' + Math.min(...su) + ' sampai ' + Math.max(...su) + ' derajat, jumlah hujan ' + tot + ' milimeter.';
    /* ringkasan BMKG pada rentang waktu yang sama (periode BMKG dengan t di antara awal dan akhir prakiraan di atas) */
    let bd = '';
    if (K[i] && mode !== 'sim') {
      const t0 = J[0].t, t1 = J[J.length - 1].t, Y = K[i].J.filter(y => y.t >= t0 && y.t <= t1);
      if (Y.length >= 8) bd = '<p class="note bm-bd"><b>Pembanding BMKG</b> pada rentang yang sama: suhu ' + Math.min(...Y.map(y => y.suhu)) + '–' + Math.max(...Y.map(y => y.suhu)) +
        '°C, jumlah hujan ' + Math.round(Y.reduce((s, y) => s + (+y.tp || 0), 0) * 10) / 10 + ' mm (Open-Meteo: ' + Math.min(...su) + '–' + Math.max(...su) + '°C, ' + tot + ' mm). Kedua sumber dapat berbeda, terutama pada hujan.</p>';
    }
    return '<section class="card">' + h2 +
      '<p class="lead">Suhu ' + Math.min(...su) + '–' + Math.max(...su) + '°C, jumlah hujan ' + tot + ' mm dalam ' + J.length * 3 + ' jam ke depan.</p>' +
      grafikBMKG('c3', J, { w: lebar('half'), now, label }) +
      '<p class="note">Geser jari atau kursor di atas grafik untuk melihat tiap periode. Panah angin menunjuk ke arah angin bertiup (ke mana asap terbawa).</p>' +
      tabelData('Tabel prakiraan cuaca', ['Waktu', 'Cuaca', 'Suhu', 'Hujan', 'Lembap', 'Angin', 'Jarak pandang'], J.map(x => [dayLabel(x.t, now) + ' ' + jam(x.t), esc(x.cuaca), x.suhu + '°C', (+x.tp || 0) + ' mm',
        x.hu != null ? x.hu + '%' : '–', x.ws != null ? x.ws + ' km/jam' + (x.wd != null ? ' dari ' + compass(x.wd) : '') : '–', x.vis != null ? x.vis + ' km' : '–'])) +
      '<p class="note">Sumber: Open-Meteo (model cuaca global), prakiraan per 3 jam. ' + (bmode === 'old' ? 'Prakiraan tersimpan, diambil ' : 'Diambil ') + jam(wibStamp(bAt)) + ' WIB. Jarak pandang berasal dari model cuaca dan belum tentu memperhitungkan asap kebakaran.' +
      (mode === 'sim' ? ' Mode simulasi hanya mengubah angka kualitas udara; cuaca dan iklim di halaman ini tetap data nyata.' : '') + '</p>' + bd + '</section>';
  }

  /* Prakiraan harian 14 hari (model Open-Meteo) */
  function kartu14(i) {
    const h2 = '<h2>' + ikon('calendar', 20) + ' Prakiraan 14 hari</h2>', H = HR[i], now = hariIni();
    const D = H ? H.filter(x => x.t >= now).slice(0, 14) : [];
    if (D.length < 2 || !D.some(x => x.tx != null)) {
      if (hmode === 'idle' || hmode === 'loading') return '<section class="card">' + h2 + '<p class="lead">Memuat prakiraan harian…</p><div class="sk3"></div></section>';
      return '<section class="card">' + h2 + '<p class="lead">Prakiraan harian belum bisa dimuat.</p><button class="btn ghost" data-a="harian">' + ikon('refresh', 18) + ' Coba lagi</button></section>';
    }
    const basah = D.filter(x => x.pp != null && x.pp >= 60).length;
    const label = 'Prakiraan ' + D.length + ' hari: ' + basah + ' hari dengan peluang hujan 60 persen atau lebih.';
    return '<section class="card">' + h2 +
      '<p class="lead"><b>' + basah + ' dari ' + D.length + ' hari</b> berpeluang hujan 60% atau lebih.</p>' +
      grafik14('c14', D, { w: lebar('half'), hariIni: now, label }) +
      tabelData('Tabel prakiraan harian', ['Tanggal', 'Suhu', 'Peluang hujan', 'Hujan'], D.map(x => [namaHari(x.t) + ', ' + tglPendek(x.t),
        x.tn != null && x.tx != null ? Math.round(x.tn) + '–' + Math.round(x.tx) + '°C' : '–', x.pp != null ? x.pp + '%' : '–', x.ch != null ? x.ch + ' mm' : '–'])) +
      '<p class="note">Sumber: Open-Meteo (model cuaca global). Makin jauh harinya, makin kurang pasti. Prakiraan BMKG tampil sebagai pembanding pada kartu cuaca 3 hari. ' +
      (hmode === 'old' ? 'Data tersimpan, diambil ' : 'Diambil ') + jam(wibStamp(hAt)) + ' WIB.</p></section>';
  }

  /* Kekeringan: hari tanpa hujan (Open-Meteo), hujan 90 hari dibanding normal (NASA POWER) */
  function kartuKering(i) {
    const w = WILAYAH[i], hh = IKLIM[i].hh, mm = normalBulanan(hh), kr = bulanKering(hh), b = bulanIni(), now = hariIni();
    const hth = HR[i] ? hariTanpaHujan(HR[i], now) : null, pw = PW[i], hv = pw ? hujanVsNormal(pw.D, hh, 90) : null;
    const tile = (lbl, val, sub, c) => '<div class="tile" style="--tc:' + c + '"><small>' + lbl + '</small><b>' + val + '</b><span>' + sub + '</span></div>';
    const memuat = hmode === 'idle' || hmode === 'loading';
    const t1 = hth
      ? tile('Hari tanpa hujan', (hth.lengkap ? '' : '≥ ') + hth.n + '<small> hari</small>', HTH_KAT[kategoriHTH(hth.n)][1] + (hth.akhir ? '; hujan terakhir ' + tglPendek(hth.akhir.t) + ' (' + hth.akhir.ch + ' mm)' : ''), 'var(--smoke)')
      : tile('Hari tanpa hujan', '–', memuat ? 'memuat…' : 'data belum bisa dimuat', 'var(--smoke)');
    const t2 = hv
      ? tile('Hujan 90 hari', hv.persen + '<small>% dari normal</small>', 'Sifat hujan ' + SIFAT_HUJAN[hv.sifat][1].toLowerCase() + ' (' + hv.total + ' dari ' + hv.normal + ' mm)', 'var(--hujan)')
      : tile('Hujan 90 hari', '–', pBusy[i] || !pGagal[i] ? 'memuat…' : 'data belum bisa dimuat', 'var(--hujan)');
    const t3 = tile('Normal ' + NAMA_BULAN[b], mm[b] + '<small> mm</small>', kr[b] ? 'bulan relatif kering' : 'bulan relatif basah', 'var(--mute)');

    const alasan = [];
    if (hth && hth.n >= 11) alasan.push(hth.n + ' hari tanpa hujan');
    if (hv && hv.sifat === 0) alasan.push('hujan 90 hari di bawah normal (' + hv.persen + '%)');
    if (kr[b]) alasan.push(NAMA_BULAN[b] + ' termasuk bulan relatif kering');
    const al = !hth && !hv ? ''
      : alasan.length
        ? '<div class="vdc wait"><span class="vi">' + ikon('alert', 22) + '</span><div><b>Waspada lahan mengering</b><br>' + alasan.join('; ') + '. Lahan, terutama gambut, lebih mudah terbakar saat kering, sehingga risiko kabut asap meningkat.</div></div>'
        : '<div class="vdc ok"><span class="vi">' + ikon('drop', 22) + '</span><div><b>Hujan masih cukup</b><br>Belum ada tanda kekeringan dari data hujan terakhir.</div></div>';

    let gr;
    if (hv) gr = grafik90('c90', hv.R, { w: lebar('half'), label: 'Jumlah hujan 90 hari sampai ' + tglPendek(hv.sampai) + ': ' + hv.total + ' milimeter, normalnya ' + hv.normal + ' milimeter (' + hv.persen + ' persen).' }) +
      '<ul class="lg key"><li><i class="kl"></i>Hujan tercatat (dijumlahkan)</li><li><i class="kl kn"></i>Normal 1991–2020</li></ul>' +
      tabelData('Tabel hujan harian 90 hari', ['Tanggal', 'Hujan', 'Jumlah', 'Normal'], hv.R.slice().reverse().map(x => [tglPendek(x.t), x.ch + ' mm', x.kum + ' mm', x.kumN + ' mm']));
    else if (pGagal[i] && !pBusy[i]) gr = '<p class="lead">Data hujan 90 hari belum bisa dimuat.</p><button class="btn ghost" data-a="power">' + ikon('refresh', 18) + ' Coba lagi</button>';
    else gr = '<div class="sk3"></div>';

    return '<section class="card">' + '<h2>' + ikon('drop', 20) + ' Hujan dan kekeringan</h2><div class="tiles">' + t1 + t2 + t3 + '</div>' + al +
      (alasan.length ? '<button class="btn ghost" data-tab="riau">' + ikon('fire', 18) + ' Lihat titik panas</button>' : '') +
      '<h3 class="sub">Jumlah hujan 90 hari dibanding normal</h3>' + gr +
      '<p class="note">Hari tanpa hujan: perkiraan model Open-Meteo sampai kemarin; hari disebut hujan bila minimal 1 mm; kategori menurut BMKG (1–5 hari sangat pendek, 6–10 pendek, 11–20 menengah, 21–30 panjang, 31–60 sangat panjang, lebih dari 60 ekstrem panjang). ' +
      'Hujan 90 hari: NASA POWER, tertinggal 3–5 hari' + (hv ? ' (sampai ' + tglPendek(hv.sampai) + ')' : '') + ', dibanding normal 1991–2020 dari sumber yang sama; sifat hujan memakai batas BMKG (bawah normal &lt; 85%, normal 85–115%, atas normal &gt; 115%). ' +
      'Peta hari tanpa hujan resmi diterbitkan BMKG tiap dasarian.</p></section>';
  }

  /* Normal iklim bulanan 1991–2020 (NASA POWER, data tetap di js/iklim.js) */
  function kartuIklim(i) {
    const w = WILAYAH[i], I = IKLIM[i], mm = normalBulanan(I.hh), kr = bulanKering(I.hh), b = bulanIni();
    const kering = NAMA_BULAN.filter((_, m) => kr[m]), setahun = mm.reduce((s, v) => s + v, 0);
    const label = 'Curah hujan normal bulanan ' + w.s + ', 1991 sampai 2020: tertinggi ' + NAMA_BULAN[mm.indexOf(Math.max(...mm))] + ' ' + Math.max(...mm) + ' milimeter, terendah ' + NAMA_BULAN[mm.indexOf(Math.min(...mm))] + ' ' + Math.min(...mm) + ' milimeter.';
    return '<section class="card"><h2>' + ikon('calendar', 20) + ' Iklim bulanan (1991–2020)</h2>' +
      '<p class="lead">Rata-rata 30 tahun untuk titik data ' + esc(w.s) + ': hujan sekitar <b>' + setahun + ' mm setahun</b>, suhu rata-rata ' + Math.min(...I.t) + '–' + Math.max(...I.t) + '°C sepanjang tahun.</p>' +
      grafikIklim('ci', I, kr, b, { w: lebar('half'), label }) +
      '<ul class="lg key"><li><i class="kbh"></i>Curah hujan normal (mm/bulan)</li><li><i class="kwk"></i>Bulan relatif kering</li><li><i class="kbi"></i>Bulan ini</li></ul>' +
      (kering.length ? '<p><b>Bulan relatif kering: ' + kering.join(', ') + '.</b> Pada bulan-bulan ini lahan lebih mudah terbakar, jadi kewaspadaan terhadap kabut asap perlu ditingkatkan.</p>' : '') +
      tabelData('Tabel iklim bulanan', ['Bulan', 'Hujan', 'Suhu rata-rata', 'Maks', 'Min', 'Keterangan'], mm.map((v, m) => [NAMA_BULAN[m], v + ' mm', I.t[m] + '°C', I.tx[m] + '°C', I.tn[m] + '°C',
        [kr[m] ? 'relatif kering' : '', m === b ? 'bulan ini' : ''].filter(Boolean).join(', ') || '–'])) +
      '<p class="note">Sumber: NASA POWER (reanalisis MERRA-2, resolusi sekitar 50 km), periode normal 1991–2020 seperti yang dipakai BMKG. Nilai model, bukan pengamatan stasiun; titik data yang berdekatan dapat bernilai sama. ' +
      'Bulan relatif kering: normal di bawah 85% rata-rata bulanan wilayah itu (patokan rancangan, bukan penetapan musim oleh BMKG). Riau berpola hujan dua puncak, sehingga banyak wilayahnya tidak punya musim kemarau yang tegas.</p></section>';
  }

  function viewCuaca() {
    const i = S.city;
    return kartuGaleri() + '<div class="cols"><div class="stack">' + kartuCuaca3(i) + kartu14(i) + '</div><div class="stack">' + kartuKering(i) + kartuIklim(i) + '</div></div>';
  }

  /* ---------- halaman 3: Se-Riau ---------- */
  function kartuKiriman(i) {
    const d = D[i];
    let body;
    if (!d.wind) body = '<p class="lead">Data arah angin tidak tersedia, jadi indikasi tidak dapat dihitung.</p>';
    else {
      const spd = Math.round(d.wind.spd);
      const cmp = '<div class="wind">' + kompas(d.wind.dir) + '<p><b>Angin dari ' + compass(d.wind.dir) + '</b><br>' + spd + ' km/jam' + (d.wind.spd < 3 ? ', lemah' : '') + '</p></div>';
      if (d.wind.spd < 3) body = cmp + '<p class="note">Angin lemah (di bawah 3 km/jam), jadi asap cenderung bertahan di tempat dan indikasi tidak dihitung.</p>';
      else {
        const s = findSource(i, WILAYAH, D);
        if (s) {
          const a = kat(D[s.j].aqi), b = kat(d.aqi);
          body = cmp + '<div class="flow"><div class="node" style="background:' + a.c1 + ';color:' + a.fg + '"><small>' + esc(WILAYAH[s.j].s) + '</small><b>' + D[s.j].aqi + '</b></div>' +
            '<div class="link">' + ikon('right', 22) + '<small>± ' + s.km + ' km</small></div>' +
            '<div class="node" style="background:' + b.c1 + ';color:' + b.fg + '"><small>' + esc(WILAYAH[i].s) + '</small><b>' + d.aqi + '</b></div></div>' +
            '<p><b>Kemungkinan terbawa dari ' + esc(WILAYAH[s.j].s) + '</b> (± ' + s.km + ' km, arah datangnya angin).</p>';
        } else body = cmp + '<p>Tidak ada indikasi asap kiriman dari wilayah sekitar saat ini.</p>';
      }
      body += '<p class="note">Perkiraan sederhana dari arah angin permukaan, jarak, dan selisih AQI antarwilayah, bukan penelusuran asal asap.</p>';
    }
    return '<section class="card a-asap"><h2>' + ikon('wind', 20) + ' Indikasi asap kiriman</h2>' + body + '</section>';
  }

  /* Titik panas satelit di sekitar wilayah terpilih dan di arah datangnya angin.
     Tidak tampil pada mode simulasi (arah angin simulasi bukan data nyata). */
  function kartuApi(i) {
    if (mode === 'sim') return '';
    const w = WILAYAH[i], d = D[i], kartu = isi => '<section class="card a-api"><h2>' + ikon('fire', 20) + ' Titik panas satelit</h2>' + isi + '</section>';
    if (amode === 'loading') return kartu('<p class="lead">Memuat titik panas satelit…</p><div class="sk3"></div>');
    if (amode === 'off' || !A) return kartu('<p class="lead">Titik panas satelit belum bisa dimuat. Data lain di halaman ini tetap berjalan.</p>' +
      '<button class="btn ghost" data-a="api">' + ikon('refresh', 18) + ' Coba lagi</button>');
    const T = titik(), now = wibStamp(Date.now());
    const angin = d && d.wind && d.wind.spd >= 3 ? d.wind.dir : null;
    const r = analisisApi(T, w.la, w.lo, angin, KM_DEKAT, KM_HULU, SUDUT_HULU);
    const tile = (lbl, val, sub) => '<div class="tile" style="--tc:var(--api)"><small>' + lbl + '</small><b>' + val + '</b><span>' + sub + '</span></div>';
    const tiles = '<div class="tiles">' + tile('Riau dan sekitarnya', T.length, 'titik, ' + JAM_API + ' jam terakhir') +
      tile('Dalam ' + KM_DEKAT + ' km', r.dekat, 'dari titik data ' + esc(w.s)) +
      tile('Terdekat', r.terdekat == null ? '–' : '± ' + r.terdekat + '<small> km</small>', r.terdekat == null ? 'tidak ada titik' : 'dari titik data') + '</div>';
    let al;
    if (!T.length) al = '<p>' + (A.petak ? 'Tidak ada titik panas terdeteksi di Riau dan sekitarnya dalam ' + JAM_API + ' jam terakhir.' : 'Data satelit untuk ' + JAM_API + ' jam terakhir belum tersedia dari NASA.') + '</p>';
    else if (angin == null) al = '<p class="note">' + (d && d.wind ? 'Angin lemah (di bawah 3 km/jam), jadi titik panas di arah datangnya angin tidak dihitung.' : 'Data arah angin tidak tersedia, jadi titik panas di arah datangnya angin tidak dihitung.') + '</p>';
    else if (r.hulu.length) al = '<div class="vdc wait"><span class="vi">' + ikon('fire', 22) + '</span><div><b>' + r.hulu.length + ' titik panas di arah datangnya angin</b><br>Dalam ' + KM_HULU + ' km ke arah ' + compass(angin) + ', terdekat ± ' + r.hulu[0].km + ' km. Asap dari titik ini dapat terbawa ke ' + esc(w.s) + '.</div></div>';
    else al = '<div class="vdc ok"><span class="vi">' + ikon('check', 22) + '</span><div><b>Tidak ada titik panas di arah datangnya angin</b><br>Dalam ' + KM_HULU + ' km ke arah ' + compass(angin) + ' (asal angin).</div></div>';
    return kartu(tiles + al +
      '<p class="note">' + (T.length ? 'Deteksi terbaru ' + waktuLalu(T[0].t, now) + ' WIB (' + esc(T[0].sat) + '). ' : '') +
      'Titik panas adalah anomali panas yang terdeteksi satelit VIIRS (NOAA-20, NOAA-21, Suomi NPP) saat melintas, sekitar pukul 01.00–03.00 dan 13.00–15.00 WIB. Titik panas belum tentu kebakaran lahan, dan api dapat tertutup awan atau asap tebal. ' +
      'Sumber: NASA FIRMS lewat NASA GIBS, ' + (amode === 'old' ? 'tersimpan, diambil ' : 'diambil ') + jam(wibStamp(aAt)) + ' WIB. Informasi resmi kebakaran hutan dan lahan: BPBD dan SiPongi+ Kementerian Kehutanan.</p>');
  }

  function viewRiau() {
    if (mode === 'loading') return skeleton(S.city);
    if (mode === 'off') return empty();
    const i = S.city, d = D[i], w = WILAYAH[i];
    const order = peringkat(D), mx = Math.max(150, ...order.map(k => D[k].aqi));
    const rows = order.map(k => {
      const kt = kat(D[k].aqi), x = mode === 'sim' ? null : cuaca(k);
      const wx = x ? '<span class="rk-w' + (berasap(x) ? ' hz' : '') + '">' + ikonCuaca(x, 20) + x.suhu + '° ' + esc(x.cuaca) + '</span>' : '';
      return '<button class="rk" data-c="' + k + '"' + (k === i ? ' aria-current="true"' : '') + '><span class="rk-t"><span class="rk-n">' + esc(WILAYAH[k].n) + '<small>' + kt.n + '</small>' + wx + '</span><span class="rk-v">' + D[k].aqi + '</span></span>' +
        '<span class="rk-b"><i style="width:' + Math.max(2, D[k].aqi / mx * 100).toFixed(1) + '%;background:' + kt.c1 + '"></i></span></button>';
    }).join('');
    const src = d && d.wind ? findSource(i, WILAYAH, D) : null;
    /* Lapisan tambahan peta (bukan pada simulasi): titik panas satelit dan stasiun ukur */
    const lap = mode === 'sim' ? null : { api: titik(), st: stasiun() };
    const kunciLap = lap && (lap.api.length || lap.st.length)
      ? '<ul class="lg key">' + (lap.api.length ? '<li><i class="kap"></i>Titik panas satelit ' + JAM_API + ' jam</li>' : '') +
        (lap.st.length ? '<li><i class="kst"></i>Stasiun ukur</li>' : '') + '</ul>' : '';

    const peta1 = '<section class="card a-peta"><h2>' + ikon('map', 20) + ' Peta 12 kabupaten/kota</h2>' +
      '<p class="lead">Tiap wilayah diwarnai menurut kategori AQI-nya. Lingkaran berisi angka AQI di titik data (pusat kota atau ibu kota kabupaten). Sentuh wilayah atau lingkaran untuk memilih.</p>' + peta(D, i, src, lebar('half'), skalaTeks(), lap) + legenda() + kunciLap +
      '<p class="note">Garis tebal: <b>' + esc(w.s) + '</b> (wilayah terpilih). Nama yang tidak muat pada layar sempit tidak ditampilkan; urutan lengkap ada di peringkat. Warna satu wilayah berasal dari satu titik data, jadi bagian lain wilayah yang luas bisa berbeda. Batas wilayah: BPS (geoBoundaries); sungai: © kontributor OpenStreetMap.' +
      (lap && lap.api.length ? ' Titik panas di luar bingkai peta tidak digambar, tetapi tetap dihitung pada kartu titik panas.' : '') + '</p></section>';

    const rank = '<section class="card a-rank"><h2>Peringkat (AQI tertinggi di atas)</h2><div class="rks">' + rows + '</div>' +
      (order.length < WILAYAH.length ? '<p class="note">' + (WILAYAH.length - order.length) + ' wilayah belum bisa dimuat.</p>' : '') + '</section>';

    let det;
    if (d) {
      const c = kat(d.aqi), x = mode === 'sim' ? null : cuaca(i);
      det = '<section class="card a-det"><h2>' + esc(w.n) + '</h2><div class="det-top"><b>' + d.aqi + '</b>' + lencana(c) + '<small class="note">US AQI</small></div>' +
        (x ? '<div class="det-wx' + (berasap(x) ? ' hz' : '') + '">' + ikonCuaca(x, 44) + '<p><b>' + x.suhu + '°C, ' + esc(x.cuaca) + '</b><br><small>Prakiraan Open-Meteo' + (x.hu != null ? ', kelembapan ' + x.hu + '%' : '') + '</small></p></div>' : '') +
        (d.wind ? '<div class="wind">' + kompas(d.wind.dir) + '<p>Angin dari <b>' + compass(d.wind.dir) + '</b>, ' + Math.round(d.wind.spd) + ' km/jam.</p></div>' : '<p class="note">Data angin tidak tersedia.</p>') + '</section>';
    } else det = '<section class="card a-det"><h2>' + esc(w.n) + '</h2><p>Data wilayah ini belum bisa dimuat.</p></section>';

    return '<div class="cols riau">' + peta1 + rank + det + (d ? kartuKiriman(i) : '') + kartuApi(i) + '</div>';
  }

  /* ---------- halaman 4: Rencana ---------- */
  function viewRencana() {
    const i = S.city, d = D[i], kg = KEGIATAN[S.act];
    const pick = '<section class="card"><h2>Pilih kegiatan</h2><p class="lead">Wilayah: <b>' + esc(WILAYAH[i].s) + '</b>. Ganti lewat pilihan wilayah di atas.</p>' +
      '<div class="acts" role="group" aria-label="Pilih kegiatan">' + KEGIATAN.map((a, k) => '<button class="act" data-act="' + k + '" aria-pressed="' + (k === S.act) + '"><span class="ico">' + ikon(a.ikon, 20) + '</span><span>' + a.nama + '<small>cocok bila AQI ≤ ' + a.batas + '</small></span></button>').join('') + '</div>' +
      '<p class="note">Batas AQI adalah patokan umum, bukan standar resmi. Kelompok sensitif sebaiknya memilih jam dengan AQI lebih rendah lagi.</p></section>';
    if (mode === 'loading') return pick + skeleton(i);
    if (!d) return '<div class="cols asym">' + pick + empty() + '</div>';

    const H = d.H, lim = kg.batas, Wn = windows(H, lim), best = terbaik(H);
    const rg = Wn.map(w => rentang(H, w)), panjang = rg.reduce((m, x) => x.durasi > m ? x.durasi : m, 0);
    let cls, ttl, tx;
    if (!Wn.length) { cls = 'no'; ttl = 'Belum ada jam yang cocok'; tx = 'Dalam 48 jam ke depan AQI selalu di atas ' + lim + '.'; }
    else if (Wn[0][0] === 0) { cls = 'ok'; ttl = 'Sekarang cocok'; tx = 'Memenuhi syarat sampai ' + (rg[0].hariSelesai ? rg[0].hariSelesai + ' ' : '') + rg[0].selesai + '.'; }
    else { cls = 'wait'; ttl = 'Tunggu dulu'; tx = 'Jendela terdekat: ' + rg[0].hari + ' ' + rg[0].mulai + '–' + (rg[0].hariSelesai ? rg[0].hariSelesai + ' ' : '') + rg[0].selesai + '.'; }

    /* Tanpa jam aman: pemberitahuan sudah ada di kotak keputusan; tambahkan saran alternatif */
    let alt = '';
    if (!Wn.length) {
      const a = alternatif(H, lim);
      let saran = 'pindahkan kegiatan ke dalam ruangan atau tunda sampai udara membaik.';
      if (a >= 0) {
        const ra = rentang(H, windows(H, KEGIATAN[a].batas)[0]);
        saran = 'pilih kegiatan yang lebih ringan atau lakukan di dalam ruangan. “' + esc(KEGIATAN[a].nama) + '” masih memungkinkan pada ' + ra.hari + ' ' + ra.mulai + '–' + (ra.hariSelesai ? ra.hariSelesai + ' ' : '') + ra.selesai + '.';
      }
      alt = '<p><b>Saran alternatif:</b> ' + saran + '</p>';
    }

    const aman = '<section class="card"><h2>' + esc(WILAYAH[i].s) + ': ' + kg.nama.toLowerCase() + '</h2>' +
      '<div class="vdc ' + cls + '"><span class="vi">' + ikon(cls === 'ok' ? 'check' : cls === 'wait' ? 'clock' : 'alert', 22) + '</span><div><b>' + ttl + '</b><br>' + tx + '</div></div>' +
      (Wn.length ? '<h3 class="sr">Jam aman</h3><ul class="wl">' + rg.slice(0, 6).map(x => '<li><span><b>' + x.hari + '</b> ' + x.mulai + '–' + (x.hariSelesai ? x.hariSelesai + ' ' : '') + x.selesai + '</span><span class="dur">' + x.durasi + ' jam' + (x.durasi === panjang && rg.length > 1 ? ', terpanjang' : '') + '</span></li>').join('') + '</ul>' : alt) + '</section>';

    const jmlAman = Wn.reduce((s, w) => s + w[1] - w[0] + 1, 0);
    const gw = '<section class="card"><h2>' + ikon('clock', 20) + ' Garis waktu 48 jam</h2>' +
      garisWaktu(H, lim, lebar('right'), 'Garis waktu 48 jam. ' + jmlAman + ' dari ' + H.length + ' jam memenuhi syarat AQI ' + lim + ' atau lebih rendah.') +
      '<ul class="lg key"><li><i class="tall"></i>Batang tinggi hijau: memenuhi syarat (AQI ≤ ' + lim + ')</li><li><i class="short"></i>Batang pendek bergaris: di atas batas</li></ul>' + tabelJam(H) + '</section>';

    const bc = kat(H[best].a), bx = mode === 'sim' ? null : cuaca(i, H[best].t);
    const jb = '<section class="card best"><h2>Jam terbaik</h2><p class="big">' + fmtT(H, best) + '</p><p>AQI ' + H[best].a + ' (' + bc.n + '), terendah dalam 48 jam ke depan.' + (mode === 'sim' ? ' Ini data simulasi.' : '') + '</p>' +
      (bx ? '<p class="best-wx">' + ikonCuaca(bx, 32) + '<span>Prakiraan cuaca sekitar jam itu: <b>' + esc(bx.cuaca) + ', ' + bx.suhu + '°C</b></span></p>' : '') + '</section>';

    return '<div class="cols asym">' + pick + '<div class="stack">' + aman + gw + jb + '</div></div>';
  }

  /* ---------- halaman 5: Catatan ---------- */
  function viewCatatan() {
    if (dsel === null) { const x = C.diary.find(e => e.d === hariIni()); dsel = x ? x.sy.slice() : []; }
    const ins = pola(C.diary), done = KESIAPAN.filter(k => C.chk[k.kode]).length;
    const hist = C.diary.slice().sort((a, b) => b.d.localeCompare(a.d)).slice(0, 8);
    const bergejala = C.diary.filter(x => x.aqi != null && x.sy.length).length, tanpa = C.diary.filter(x => x.aqi != null && !x.sy.length).length;

    const form = '<section class="card"><h2>Catat hari ini</h2>' +
      '<fieldset class="gj"><legend class="lead">Centang gejala yang dirasakan hari ini. Bila tidak ada, simpan tanpa mencentang.</legend>' +
      GEJALA.map(g => '<label class="ck"><input type="checkbox" data-sy="' + g + '"' + (dsel.includes(g) ? ' checked' : '') + '><span class="box">' + ikon('check', 16) + '</span><span>' + g + '</span></label>').join('') + '</fieldset>' +
      (dsel.includes('Sesak napas') ? '<p class="warn">Bila sesak berat atau nyeri dada, segera ke fasilitas kesehatan.</p>' : '') +
      '<button class="btn" data-a="savediary">' + ikon('check', 18) + ' Simpan catatan</button>' +
      '<p class="note">Satu catatan per tanggal. Setiap catatan menyimpan AQI wilayah terpilih saat itu (hanya dari data langsung).</p></section>';

    const pat = '<section class="card"><h2>Pola pribadi</h2>' + (ins
      ? '<div class="stats"><div class="stat-b"><small>' + ins.w + ' hari bergejala</small><b>' + ins.mw + '</b><small>rata-rata AQI</small></div><div class="stat-b"><small>' + ins.n + ' hari tanpa gejala</small><b>' + ins.mn + '</b><small>rata-rata AQI</small></div></div>' +
        '<p><b>' + (ins.mw > ins.mn + 10 ? 'Gejala cenderung muncul pada hari ketika udara lebih buruk.' : 'Belum tampak hubungan yang jelas antara gejala dan AQI.') + '</b></p>' +
        '<p class="note">Bukan diagnosis dan tidak membuktikan hubungan sebab-akibat. Pola ini dihitung dari catatan pribadi yang jumlahnya masih sedikit.</p>'
      : '<p class="lead">Data belum cukup. Pola tampil setelah ada sekurang-kurangnya 3 hari bergejala dan 3 hari tanpa gejala, masing-masing dengan data AQI langsung.</p><p class="note">Saat ini: ' + bergejala + ' hari bergejala dan ' + tanpa + ' hari tanpa gejala.</p>') +
      (hist.length ? '<div class="hist">' + hist.map(x => '<div class="hs"><span>' + tglPendek(x.d) + ', ' + esc(x.c) + (x.aqi != null ? ', AQI ' + x.aqi : '') + '</span><span>' + (x.sy.length ? esc(x.sy.join(', ')) : 'Tanpa gejala') + '</span></div>').join('') + '</div>' : '') + '</section>';

    const ck = '<section class="card"><h2>Kesiapan keluarga (' + done + ' dari ' + KESIAPAN.length + ')</h2>' +
      '<div class="prog" role="progressbar" aria-label="Kemajuan kesiapan keluarga" aria-valuemin="0" aria-valuemax="' + KESIAPAN.length + '" aria-valuenow="' + done + '"><i style="width:' + (done / KESIAPAN.length * 100) + '%"></i></div>' +
      KESIAPAN.map(k => '<label class="ck"><input type="checkbox" data-ck="' + k.kode + '"' + (C.chk[k.kode] ? ' checked' : '') + '><span class="box">' + ikon('check', 16) + '</span><span>' + k.teks + '</span></label>').join('') + '</section>';

    const priv = '<section class="card priv"><p>Catatan hanya tersimpan di perangkat ini dan tidak dikirim ke server.</p></section>';
    return '<div class="cols"><div class="stack">' + form + pat + '</div><div class="stack">' + ck + priv + '</div></div>';
  }

  /* ---------- render ---------- */
  function focusSel(el) {
    if (!el || !el.getAttribute) return null;
    for (const a of ['data-tab', 'data-c', 'data-act', 'data-p', 'data-sy', 'data-a', 'data-ck', 'data-peta']) {
      if (el.hasAttribute(a)) return el.tagName.toLowerCase() + '[' + a + '="' + el.getAttribute(a) + '"]';
    }
    return null;
  }

  function render() {
    const sel = focusSel(document.activeElement);
    $('tabs').innerHTML = TAB.map(t => '<button data-tab="' + t.kode + '"' + (S.tab === t.kode ? ' aria-current="page"' : '') + '>' + ikon(t.ikon, 22) + '<span>' + t.label + '</span></button>').join('');
    $('banner').innerHTML = mode === 'sim' ? '<div class="simb" role="status"><span>Mode simulasi aktif. Angka hanya contoh peragaan.</span><button class="chip" data-a="simoff">Keluar</button></div>' : '';
    $('simb').textContent = mode === 'sim' ? 'Matikan simulasi' : 'Aktifkan simulasi';
    $('simb').setAttribute('aria-pressed', mode === 'sim');
    $('sim').hidden = mode !== 'sim';
    statusData();
    /* Warna suasana halaman (latar dan aksen) mengikuti kategori wilayah terpilih */
    const dd = mode !== 'loading' && D[S.city];
    document.documentElement.style.setProperty('--cat', dd ? kat(dd.aqi).c1 : '#5E7180');
    /* Langit latar halaman (KATEGORI.lt/lg; LATAR_NETRAL saat memuat atau gagal) */
    const L = dd ? kat(dd.aqi) : LATAR_NETRAL, rs = document.documentElement.style;
    [1, 2, 3].forEach(n => { rs.setProperty('--la' + n, L.lt[n - 1]); rs.setProperty('--lg' + n, L.lg[n - 1]); });
    rs.setProperty('--lsun', dd ? L.sun : 'transparent'); rs.setProperty('--lhz', dd ? L.haze : 0);
    const v = $('view');
    v.classList.toggle('anim', anim); anim = false;
    /* posisi geser galeri peta dipertahankan saat halaman digambar ulang (mis. data baru tiba) */
    const gal = document.querySelector('.galeri'), galX = gal ? gal.scrollLeft : 0;
    v.innerHTML = S.tab === 'hari' ? viewHari() : S.tab === 'cuaca' ? viewCuaca() : S.tab === 'riau' ? viewRiau() : S.tab === 'rencana' ? viewRencana() : viewCatatan();
    if (galX) { const g = document.querySelector('.galeri'); if (g) g.scrollLeft = galX; }
    if (S.tab === 'cuaca') amatiGaleri();
    if (ioSky) { ioSky.disconnect(); const sk = document.querySelector('.sky'); if (sk) ioSky.observe(sk); }
    if (sel) { const n = document.querySelector(sel); if (n && n !== document.activeElement) n.focus({ preventScroll: true }); }
    if (S.tab === 'cuaca') setTimeout(pastikanCuaca, 0);
  }

  /* ---------- interaksi ---------- */
  function go(t) {
    S.tab = t; anim = true; render(); window.scrollTo(0, 0);
    try { history.replaceState(null, '', '#' + t); } catch (e) { /* abaikan */ }
  }
  function simOn() { loadId++; mode = 'sim'; stale = false; simAll(); render(); }

  function teksSuara() {
    const d = D[S.city];
    if (!d) return '';
    const r = tentukanSaran(d.aqi, S.pf), p = profil(), x = mode === 'sim' ? null : cuaca(S.city);
    return (mode === 'sim' ? 'Ini data simulasi. ' : '') + 'Udara ' + WILAYAH[S.city].n + ' sekarang AQI ' + d.aqi + ', ' + KATEGORI[r.i].n + '. ' + r.kalimat + '. ' +
      r.saran.join(' ') + (r.tambahan ? ' Khusus ' + p.label + ': ' + r.tambahan : '') +
      (x ? ' Prakiraan cuaca: ' + x.cuaca + ', ' + x.suhu + ' derajat.' : '') + suaraUkur(S.city);
  }

  function onAct(el) {
    const d = el.dataset;
    if (d.tab) { go(d.tab); return; }
    if (d.peta !== undefined) { bukaPeta(+d.peta); return; }
    if (d.a === 'lbtutup') { tutupPeta(); return; }
    if (d.a === 'satelit') {
      satMuat = true; render();
      const b = document.querySelector('[data-peta="' + PETA_BMKG.findIndex(p => p.ketuk) + '"]');
      if (b) b.focus({ preventScroll: true });
      return;
    }
    if (d.a === 'gal-' || d.a === 'gal+') {
      const g = document.querySelector('.galeri'), li = g && g.querySelector('.gk');
      if (g) g.scrollBy({ left: (d.a === 'gal+' ? 1 : -1) * (li ? li.getBoundingClientRect().width + 14 : g.clientWidth),
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return;
    }
    if (d.p) { S.pf = d.p; simpanPeng(); render(); return; }
    if (d.a === 'simon') { simOn(); return; }
    if (d.a === 'spk') {
      try {
        if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
        const u = new SpeechSynthesisUtterance(teksSuara()); u.lang = 'id-ID'; speechSynthesis.speak(u);
      } catch (e) { toast('Perangkat ini tidak mendukung suara.'); }
      return;
    }
    if (d.a === 'refresh') { loadAll(true); loadCuaca(true); loadBMKG(true); loadApi(true); loadUkur(true); if (hmode !== 'idle') loadHarian(true); return; }
    if (d.a === 'cuaca') { loadCuaca(true); return; }
    if (d.a === 'api') { loadApi(true); return; }
    if (d.a === 'ukur') { loadUkur(true); return; }
    if (d.a === 'harian') { loadHarian(true); return; }
    if (d.a === 'power') { pGagal[S.city] = 0; loadPOWER(S.city, true); return; }
    if (d.a === 'simoff') { loadAll(); return; }
    if (d.c !== undefined) {
      S.city = +d.c; $('city').value = S.city; simpanPeng();
      if (S.tab === 'riau') { render(); toast(WILAYAH[S.city].n + ' dipilih'); } else go('hari');
      return;
    }
    if (d.act !== undefined) { S.act = +d.act; simpanPeng(); render(); return; }
    if (d.a === 'savediary') {
      if (mode === 'sim') { toast('Mode simulasi aktif, catatan tidak disimpan.'); return; }
      const day = hariIni(), dd = D[S.city];
      C.diary = C.diary.filter(x => x.d !== day);
      C.diary.push({ d: day, c: WILAYAH[S.city].s, aqi: (mode === 'live' && !stale && dd) ? dd.aqi : null, sy: dsel.slice() });
      if (C.diary.length > 90) C.diary = C.diary.slice(-90);
      simpanCat(); render();
      toast(mode === 'live' && !stale ? 'Catatan hari ini disimpan' : 'Catatan disimpan tanpa AQI (data langsung tidak tersedia)');
    }
  }

  /* Tooltip grafik: cari titik terdekat dari posisi pointer. Geometri dari GRAFIK[id] (svg.js).
     Grafik halaman Cuaca membawa fungsinya sendiri: idx (indeks dari posisi x), px/py (posisi
     penanda; py null = tanpa titik), tip (isi tooltip), dan noLine (tanpa garis silang). */
  function tampilkanTip(e) {
    const w = e.target.closest ? e.target.closest('.chartw') : null;
    document.querySelectorAll('.chartw.on').forEach(x => { if (x !== w) { x.classList.remove('on'); x.querySelector('.tip').hidden = true; x.querySelector('.xh').style.display = 'none'; x.querySelector('.xd').style.display = 'none'; } });
    if (!w) return;
    const m = GRAFIK[w.dataset.ch];
    if (!m) return;
    const svg = w.querySelector('svg'), r = svg.getBoundingClientRect(), sx = m.W / r.width;
    const x0 = (e.clientX - r.left) * sx;
    const i = m.idx ? m.idx(x0) : Math.max(0, Math.min(m.n - 1, Math.round((x0 - m.l) / (m.pw / (m.n - 1)))));
    const px = m.px ? m.px(i) : m.l + i * m.pw / (m.n - 1);
    const py = m.py ? m.py(i) : m.t + m.ph - Math.min(m.H[i].a, m.ymax) / m.ymax * m.ph;
    const xh = w.querySelector('.xh'), xd = w.querySelector('.xd'), tip = w.querySelector('.tip');
    xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.style.display = m.noLine ? 'none' : '';
    if (py == null) xd.style.display = 'none';
    else { xd.setAttribute('cx', px); xd.setAttribute('cy', py); xd.style.display = ''; }
    w.classList.add('on');
    tip.hidden = false;
    tip.innerHTML = m.tip ? m.tip(i) : '<b>' + fmtT(m.H, i) + '</b><br>AQI ' + m.H[i].a + ', ' + kat(m.H[i].a).s;
    tip.style.left = Math.max(0, Math.min(r.width - tip.offsetWidth, px / sx - tip.offsetWidth / 2)) + 'px';
  }

  /* ---------- pasang ---------- */
  $('latar').innerHTML = latar();
  /* Bilah menu transparan di atas langit; diberi latar saat menempel di atas layar ketika halaman digulir */
  const lekat = () => { const t = $('tabs'); t.classList.toggle('lekat', window.scrollY > 0 && t.getBoundingClientRect().top <= 1); };
  window.addEventListener('scroll', lekat, { passive: true });
  $('city').innerHTML = WILAYAH.map((c, i) => '<option value="' + i + '">' + esc(c.n) + (c.ik ? ' (' + esc(c.ik) + ')' : '') + '</option>').join('');
  $('city').value = S.city;

  document.addEventListener('click', e => { const el = e.target.closest('[data-tab],[data-c],[data-act],[data-p],[data-a],[data-peta]'); if (el) onAct(el); });

  /* Galeri peta BMKG: gambar yang gagal dimuat diganti keterangan; dialog peta ditutup bila latar
     di luar kotaknya diketuk; mengetuk peta di dialog memperbesar atau memperkecil */
  document.addEventListener('error', e => {
    const t = e.target;
    if (t && t.classList && t.classList.contains('pbmkg') && t.parentNode) { t.parentNode.classList.add('gagal'); petaGagal[+t.parentNode.dataset.peta] = t.getAttribute('src'); }
    if (t && t.id === 'lb-img') $('lb-k').textContent = 'Gambar BMKG belum bisa dimuat. Coba lagi nanti atau buka situs BMKG.';
  }, true);
  $('lb').addEventListener('click', e => { if (e.target === $('lb')) tutupPeta(); });
  $('lb-img').addEventListener('click', e => e.target.classList.toggle('z'));
  $('city').onchange = e => { S.city = +e.target.value; simpanPeng(); render(); };
  document.addEventListener('pointermove', tampilkanTip);
  document.addEventListener('pointerdown', tampilkanTip);
  $('rf').onclick = () => { if (mode === 'sim') { toast('Keluar dari simulasi dulu untuk memuat data nyata.'); return; } loadAll(true); loadCuaca(true); loadBMKG(true); loadApi(true); loadUkur(true); if (hmode !== 'idle') loadHarian(true); };
  document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('g[data-c]')) { e.preventDefault(); onAct(e.target); } });
  document.addEventListener('change', e => {
    const t = e.target, d = t.dataset;
    if (!d) return;
    if (d.ck) { C.chk[d.ck] = t.checked; simpanCat(); render(); }
    if (d.sy) { dsel = t.checked ? dsel.concat(d.sy) : dsel.filter(x => x !== d.sy); render(); }
  });
  $('lg').innerHTML = legenda();
  applyFs(); applyTheme();
  $('fm').onclick = () => { S.fs = Math.max(90, S.fs - 15); applyFs(); simpanPeng(); render(); };
  $('fp').onclick = () => { S.fs = Math.min(150, S.fs + 15); applyFs(); simpanPeng(); render(); };
  $('th-l').onclick = () => { S.theme = 'light'; applyTheme(); simpanPeng(); };
  $('th-d').onclick = () => { S.theme = 'dark'; applyTheme(); simpanPeng(); };

  /* Tombol simulasi ada di kaki halaman, sedangkan efeknya (banner dan angka) ada di atas.
     Setelah dinyalakan, halaman digulir ke atas dan diberi pemberitahuan agar perubahannya
     langsung terlihat, terutama di ponsel. */
  $('simb').onclick = () => {
    if (mode === 'sim') { loadAll(); toast('Simulasi dimatikan'); return; }
    simOn();
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    toast('Simulasi aktif: angka bukan data nyata');
  };
  $('sl').oninput = e => { simv = +e.target.value; $('sv').textContent = simv; if (mode === 'sim') { simAll(); render(); } };

  /* Ukuran grafik mengikuti lebar layar, jadi gambar ulang bila lebarnya berubah cukup jauh */
  let lw = innerWidth, rt;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (Math.abs(innerWidth - lw) >= 40 || (innerWidth >= 860) !== (lw >= 860)) { lw = innerWidth; render(); } }, 150); });

  /* Tautan langsung ke halaman (…/index.html#riau) dan perubahan hash manual */
  addEventListener('hashchange', () => {
    const t = location.hash.slice(1);
    if (t !== S.tab && TAB.some(x => x.kode === t)) { S.tab = t; render(); window.scrollTo(0, 0); }
  });

  /* ---------- pembaruan otomatis ----------
     Web statis tidak bisa menerima kiriman dari server, dan sumber data juga tidak mengirim kabar
     perubahan. Karena itu, selama halaman terbuka dan terlihat, setiap menit diperiksa sumber mana
     yang sudah melewati masa simpannya, lalu diambil ulang di latar tanpa mengosongkan tampilan:
     udara dan hasil ukur tiap 15 menit, cuaca dan titik panas tiap 1 jam (mengikuti seberapa
     sering sumbernya berubah dan batas permintaannya). Percobaan yang gagal diulang paling cepat
     5 menit kemudian. Dijeda pada mode simulasi, saat tab tersembunyi, dan saat tanpa sambungan;
     saat tab dibuka kembali atau sambungan pulih, pemeriksaan langsung dijalankan. */
  const ULANG = 5 * 60 * 1000, coba = {};
  const tempo = (k, at, segar) => Date.now() - at >= segar && Date.now() - (coba[k] || 0) >= Math.min(segar, ULANG);
  function segarkan() {
    if (document.hidden || navigator.onLine === false) return;
    if (mode !== 'sim' && mode !== 'loading' && tempo('udara', lastLoad, CACHE_SEGAR)) { coba.udara = Date.now(); loadAll(false, true); }
    if (tempo('om', bAt, OM_SEGAR)) { coba.om = Date.now(); loadCuaca(); }
    if (tempo('bmkg', kAt, BMKG_SEGAR)) { coba.bmkg = Date.now(); loadBMKG(); }
    if (tempo('api', aAt, API_SEGAR)) { coba.api = Date.now(); loadApi(); }
    if (umode !== 'none' && umode !== 'salah' && tempo('ukur', uAt, WAQI_SEGAR)) { coba.ukur = Date.now(); loadUkur(); }
    /* halaman Cuaca: hanya setelah pernah dibuka */
    if (hmode !== 'idle' && tempo('harian', hAt, HARIAN_SEGAR)) { coba.harian = Date.now(); loadHarian(); }
    const c = S.city, kp = 'power' + c;
    if (S.tab === 'cuaca' && (PW[c] ? tempo(kp, PW[c].at, POWER_SEGAR) : pGagal[c] && tempo(kp, 0, ULANG))) { coba[kp] = Date.now(); pGagal[c] = 0; loadPOWER(c); }
  }
  setInterval(segarkan, 60 * 1000);
  document.addEventListener('visibilitychange', segarkan);
  addEventListener('online', () => { for (const k in coba) coba[k] = 0; toast('Sambungan kembali. Memuat data terbaru…'); render(); segarkan(); });
  addEventListener('offline', () => { toast('Sambungan terputus. Data terakhir tetap ditampilkan.', 5000); render(); });

  /* ---------- mulai ---------- */
  loadAll();
  loadCuaca();
  loadBMKG();
  loadApi();
  loadUkur();
})();
