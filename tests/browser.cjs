// Optional browser integration test. See README.md for prerequisites.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createSocket } = require('node:dgram');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const resolver = process.env.SIMULDNS_TEST_RESOLVER || path.join(root, 'bin/dns');
const lab = process.env.SIMULDNS_TEST_LAB || path.join(root, 'bin/lab');
const key = 'dns-lab-draft-v1';

async function freePorts(count) {
  const sockets = [];
  try {
    for (let i = 0; i < count; i++) {
      const socket = createSocket('udp4');
      sockets.push(socket);
      socket.bind(0, '127.0.0.1');
      await once(socket, 'listening');
    }
    return sockets.map(socket => socket.address().port);
  } finally {
    for (const socket of sockets) socket.close();
  }
}

async function addressOf(controller) {
  const lines = createInterface({ input: controller.stderr });
  const timeout = setTimeout(() => lines.close(), 5000);
  try {
    for await (const line of lines) {
      const match = /DNS Lab at (http:\/\/\S+)/.exec(line);
      if (match) return match[1];
    }
    throw new Error('Controller failed to start');
  } finally {
    clearTimeout(timeout);
    lines.close();
    controller.stderr.resume();
  }
}

async function query(page, name, type, value) {
  await page.getByLabel('DNS name').fill(name);
  await page.getByLabel('Record type').selectOption(type);
  const reply = page.waitForResponse(r => new URL(r.url()).pathname === '/api/query');
  await page.getByRole('button', { name: 'Query', exact: true }).click();
  const data = await (await reply).json();
  assert.equal(data.rcode, 0, JSON.stringify(data));
  assert.equal(data.answers[0].value, value);
}

async function dragLink(page, from, target) {
  const handle = page.locator(`[data-link="${from}"]`);
  const destination = page.locator(`[data-node="${target}"] rect`);
  await handle.scrollIntoViewIfNeeded();
  const a = await handle.boundingBox();
  const b = await destination.boundingBox();
  assert(a && b);
  await page.mouse.move(a.x + a.width/2, a.y + a.height/2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width/2, b.y + b.height/2, {steps:12});
  await page.mouse.up();
}

async function main() {
  const ports = await freePorts(12);
  const controller = spawn(lab, ['-listen','127.0.0.1:0','-resolver',resolver], {
    cwd: root, stdio:['ignore','ignore','pipe'],
  });
  const exited = once(controller, 'exit');
  let browser;
  try {
    const address = await addressOf(controller);
    browser = await chromium.launch({args:['--disable-gpu']});
    const page = await browser.newPage({viewport: {width:1280,height:900}});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/demo', async route => {
      const response = await route.fetch();
      const demo = await response.json();
      const locals = demo.nodes.filter(n => !n.address);
      assert.equal(locals.length,11);
      locals.forEach((node,i) => {
        node.port = ports[i];
        node.delayMs = i === 0 ? 30 : 0;
      });
      await route.fulfill({response,json:demo});
    });
    await page.goto(address);
    await page.getByRole('heading',{name:'SimulDNS Console'}).waitFor();
    await page.locator('[data-node="finance"]').waitFor();
    assert.equal(await page.locator('.node').count(),13);
    // A legacy browser draft is ignored and the editor leaves it untouched.
    const legacy = JSON.stringify({entry:'legacy',host:{x:10,y:10},nodes:[]});
    await page.evaluate(({key,legacy}) => localStorage.setItem(key,legacy),{key,legacy});
    await page.getByRole('button',{name:'Run',exact:true}).click();
    await query(page, 'ci.build.eng.simul.test', '1', '10.10.10.10');
    await query(page, 'grafana.monitoring.ops.simul.test', '28', 'fd42:10:20:10::10');
    await page.locator('.span-row').filter({hasText:'Monitoring'}).waitFor();
    assert.equal(await page.locator('.span-row').filter({hasText:'Engineering'}).count(),0);
    await page.locator('.span-row').filter({hasText:'Forwarding delay'}).waitFor();

    // Browser edits stay in memory and a reload shows the bundled topology.
    await dragLink(page, 'host', 'second');
    assert.equal(await page.getByLabel('Resolver',{exact:true}).inputValue(),'second');
    assert(await page.getByRole('button',{name:'Query',exact:true}).isDisabled());
    await page.reload();
    await page.getByText('Click Remake to apply your edits before querying.').waitFor();
    assert.equal(await page.getByLabel('Resolver',{exact:true}).inputValue(),'main');
    assert.equal(await page.evaluate(key => localStorage.getItem(key),key),legacy);
    await page.getByLabel('Resolver',{exact:true}).selectOption('second');
    await page.getByRole('button',{name:'Remake',exact:true}).click();
    await query(page, 'intranet.simul.test', '1', '10.0.1.10');
    await page.locator('.trace-title').filter({hasText:'intranet.simul.test'}).waitFor();
    await page.locator('.span-row').filter({hasText:'Resolver 2'}).waitFor();
    assert.equal(await page.locator('.span-row').filter({hasText:'Resolver 1'}).count(),0);
    assert.equal(await page.locator('.span-row').filter({hasText:'Forwarding delay'}).count(),0);

    // Add a route through the same drag and inspector workflow as a user.
    await page.getByRole('button',{name:'Add resolver',exact:true}).click();
    await page.getByLabel('Label',{exact:true}).fill('Dev resolver');
    await page.getByLabel('UDP port',{exact:true}).fill(String(ports[11]));
    await page.getByLabel('Records (JSON)',{exact:true}).fill('{"app.dev.test":{"A":"192.0.2.44"}}');
    const added = await page.locator('.node[aria-label^="Dev resolver,"]').getAttribute('data-node');
    assert(added);
    await page.getByRole('button',{name:'Arrange',exact:true}).click();
    await dragLink(page, 'main', added);
    const suffix = page.getByLabel('Domain suffix').last();
    await suffix.fill('dev.test');
    await dragLink(page, 'host', 'main');
    await page.getByRole('button',{name:'Arrange',exact:true}).click();
    await page.getByRole('button',{name:'Remake',exact:true}).click();
    await query(page,'app.dev.test','1','192.0.2.44');
    await page.locator('.span-row').filter({hasText:'Dev resolver'}).waitFor();
    const mainSpan = page.locator('.span-row').filter({hasText:'Resolver 1'});
    await mainSpan.click();
    await page.getByText(/Route: dev\.test\./).waitFor();
    if (process.env.SIMULDNS_TEST_SCREENSHOT) await page.screenshot({path:process.env.SIMULDNS_TEST_SCREENSHOT,fullPage:true});
    await page.setViewportSize({width:390,height:844});
    assert(await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth),
      'mobile page should scroll the canvas rather than overflow the viewport');
    assert.deepEqual(errors, []);
    await page.getByRole('button',{name:'Stop',exact:true}).click();
    await page.getByText('Stopped',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Quit',exact:true}).click();
    const [code] = await exited;
    assert.equal(code,0);
    console.log('Browser test passed: starter tree, drag routes, no topology persistence, traces, mobile layout, teardown');
  } finally {
    if (browser) await browser.close();
    if (controller.exitCode === null && controller.signalCode === null) controller.kill('SIGINT');
    await exited;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
