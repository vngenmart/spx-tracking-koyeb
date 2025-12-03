const fetch = require('node-fetch');
const puppeteer = require('puppeteer');

const WEBAPP_BASE = process.env.WEBAPP_BASE || '';
const SECRET = process.env.SHARED_SECRET || '';
const LOOP_MINUTES = parseInt(process.env.LOOP_MINUTES || '15', 10);
const REQUEST_DELAY_MS = parseInt(process.env.REQUEST_DELAY_MS || '1200', 10);
const BATCH_LIMIT = parseInt(process.env.BATCH_LIMIT || '200', 10);

// helper
function sleep(ms){ return new Promise(r=>setTimeout(r, ms)); }

async function fetchList() {
  try {
    const url = `${WEBAPP_BASE}?secret=${encodeURIComponent(SECRET)}`;
    const resp = await fetch(url, { method: 'GET' });
    const j = await resp.json();
    if (!j.ok) throw new Error(j.error || 'Bad response');
    return j.data || [];
  } catch (e) {
    console.error('fetchList error', e.toString());
    return [];
  }
}

async function postResult(tracking, row, status, time) {
  try {
    const resp = await fetch(WEBAPP_BASE, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ secret: SECRET, tracking, row, status, time })
    });
    const j = await resp.json().catch(()=>null);
    return j;
  } catch (e) {
    console.error('postResult error', e.toString());
    return null;
  }
}

async function scrapeOne(page, tn) {
  try {
    const url = 'https://spx.vn/track?' + encodeURIComponent(tn);
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    // đợi JS render
    if (page.waitForTimeout) await page.waitForTimeout(1500);
    else await sleep(1500);

    const data = await page.evaluate(() => {
      const text = document.body.innerText || '';
      const keys = [
        "Chờ lấy hàng","Người gửi đang chuẩn bị hàng","Đã lấy hàng","Đang vận chuyển","Đang giao hàng",
        "Đã giao hàng","Đã trả về","Đã hủy","In transit","Delivered","Picked up","Ready for pickup","Waiting for pickup"
      ];
      let status = null;
      for (let k of keys) {
        if (text.indexOf(k) !== -1) { status = k; break; }
      }
      if (!status) {
        const m = text.match(/(Chờ|Đang|Đã)[\s\S]{0,120}/i);
        if (m) status = m[0].replace(/\s+/g,' ').trim().slice(0,120);
      }
      if (!status) status = 'Không đọc được (JS-render)';
      const timeMatch = text.match(/\d{1,2}:\d{2}:\d{2}.*?(?:\d{1,2}\s\w+\s\d{4}|\d{4})/);
      const time = timeMatch ? timeMatch[0] : new Date().toLocaleString();
      return { status, time };
    });
    return data;
  } catch (e) {
    return { status: 'ERR: ' + e.toString(), time: new Date().toLocaleString() };
  }
}

async function mainLoop() {
  console.log('Starting main loop. WEBAPP_BASE=', !!WEBAPP_BASE ? '[SET]' : '[NOT SET]');
  if (!WEBAPP_BASE || !SECRET) {
    console.error('WEBAPP_BASE or SHARED_SECRET not set as environment variables. Exiting.');
    process.exit(1);
  }

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage']
  });
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');

  while (true) {
    try {
      console.log('--- Fetching list from sheet ---');
      const list = await fetchList();
      if (!list.length) {
        console.log('No pending tracking. Sleeping', LOOP_MINUTES, 'minutes.');
        await sleep(LOOP_MINUTES * 60000);
        continue;
      }

      const toProcess = list.slice(0, BATCH_LIMIT);
      console.log('Will process', toProcess.length, 'items');

      for (let item of toProcess) {
        const tn = item.tracking;
        const row = item.row;
        if (!tn) continue;
        console.log('Processing', tn, 'row', row);
        const result = await scrapeOne(page, tn);
        console.log('->', result.status, '|', result.time);
        await postResult(tn, row, result.status, result.time);
        await sleep(REQUEST_DELAY_MS);
      }

      console.log('Batch done. Waiting', LOOP_MINUTES, 'minutes before next run.');
      await sleep(LOOP_MINUTES * 60000);
    } catch (err) {
      console.error('Main loop error', err.toString());
      await sleep(60 * 1000);
    }
  }
  // await browser.close();
}

mainLoop().catch(e=>{ console.error('Fatal', e); process.exit(1); });
