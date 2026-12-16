// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// archery-duel online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3500);
  const info = async p => p.evaluate(() => ({
    score: document.getElementById('sb-name-l').textContent + ' ' +
      document.getElementById('sb-score-l').textContent + ' — ' +
      document.getElementById('sb-score-r').textContent + ' ' +
      document.getElementById('sb-name-r').textContent,
    turn: document.getElementById('sb-turn').textContent,
    wind: document.getElementById('sb-wind').textContent,
    ping: document.getElementById('ping').classList.contains('hidden') ? 'hidden'
      : document.getElementById('ping-ms').textContent,
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    ovName: document.getElementById('ov-name').textContent,
    ovPrimary: document.getElementById('ov-primary').textContent,
  }));
  console.log('join HOST', JSON.stringify(await info(host)));
  console.log('join GUEST', JSON.stringify(await info(guest)));

  // Tira con Spazio (mira di default) a chi tocca, finche' la partita finisce.
  async function playMatch(label, maxShots) {
    let shots = 0;
    for (let i = 0; i < maxShots; i++) {
      const hi = await info(host), gi = await info(guest);
      if (hi.overlay && gi.overlay) { console.log(label, 'over after', shots, 'shots HOST', JSON.stringify(hi), 'GUEST', JSON.stringify(gi)); return true; }
      const page = /Your turn/.test(hi.turn) ? host : /Your turn/.test(gi.turn) ? guest : null;
      if (!page) { await sleep(400); continue; }
      await page.keyboard.press('Space');
      shots++;
      await sleep(350);
      if (shots % 12 === 0) console.log(label, shots, 'HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
    }
    console.log(label, 'NOT finished HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
    return false;
  }
  const ok1 = await playMatch('match1', 1800);
  console.log('match1 finished:', ok1);
  if (ok1) {
    await host.click('#ov-primary'); await sleep(800);
    console.log('host accepted HOST', JSON.stringify(await info(host)));
    await guest.click('#ov-primary'); await sleep(3000);
    const hi = await info(host), gi = await info(guest);
    console.log('rematch HOST', JSON.stringify(hi));
    console.log('rematch GUEST', JSON.stringify(gi));
    const started = !hi.overlay && !gi.overlay;
    console.log('rematch started:', started);
    if (started) {
      // qualche freccia della rivincita per verificare lo stato relay azzerato
      for (let i = 0; i < 6; i++) {
        const h2 = await info(host), g2 = await info(guest);
        const page = /Your turn/.test(h2.turn) ? host : /Your turn/.test(g2.turn) ? guest : null;
        if (!page) { await sleep(600); continue; }
        await page.keyboard.press('Space'); await sleep(700);
      }
      console.log('rematch after arrows HOST', JSON.stringify(await info(host)), 'GUEST', JSON.stringify(await info(guest)));
    }
  }
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.forEach(l => console.log(l)); process.exit(1); });
