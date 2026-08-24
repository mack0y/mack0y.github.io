#!/usr/bin/env node
/* M&E Fresh Eggs landing chat relay — 9Router chat + order inbox.
   Local-only server, default 127.0.0.1:8125 (override with ME_RELAY_PORT,
   e.g. ME_RELAY_PORT=5124 to match the page widget's endpoint).
   - POST /api/chat   {messages:[{role,content}]}  -> 9Router chat completion (mack0y combo)
   - POST /api/order  {size, trays, name, mobile, address, total} -> append JSONL inbox
   - GET  /api/health {"ok":true}
*/
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.ME_RELAY_PORT) || 8125;
// OpenRouter (cloud) — no local 9Router needed. Use a FREE model.
const OR_BASE = 'https://openrouter.ai/api/v1';
/* load .env from server dir (never committed) */
(function(){
  try{
    var fs=require('fs'), path=require('path');
    var envPath=path.join(__dirname,'.env');
    fs.readFileSync(envPath,'utf8').split(/\r?\n/).forEach(function(line){
      var m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if(m && !(m[1] in process.env)) process.env[m[1]]=m[2];
    });
  }catch(e){}
})();
const API_KEY = process.env.ME_OR_KEY || '';
const MODEL = process.env.ME_MODEL || 'nvidia/nemotron-nano-9b-v2:free';
const INBOX = '/home/mack0y/.hermes/scripts/me-orders/inbox.jsonl';

// Live product catalog from Supabase (same source as the website).
// Public anon key is RLS-protected; identical to what index.html uses.
const SB_URL = 'https://npohyeqnaltpqzmmlmej.supabase.co';
const SB_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5wb2h5ZXFuYWx0cHF6bW1sbWVqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAwODk3NDksImV4cCI6MjA5NTY2NTc0OX0.6Dxf-GP6SCRTizmnFBPNYqAeMAaXfEFAp5LFygnq6Y8';
const SIZE_NAMES = {1:'Peewee',2:'Pullet',3:'Small',4:'Medium',5:'Large',6:'XL',7:'Jumbo'};

const https = require('https');
function sbGet(path){
  return new Promise((resolve,reject)=>{
    const req = https.request({
      host: 'npohyeqnaltpqzmmlmej.supabase.co', port: 443, path: '/rest/v1'+path, method:'GET',
      headers: { 'apikey': SB_ANON, 'Authorization':'Bearer '+SB_ANON, 'Content-Type':'application/json' }
    }, res=>{ let d=''; res.on('data',c=>d+=c); res.on('end',()=>{ try{ resolve(JSON.parse(d)); }catch(e){ reject(e);} }); });
    req.on('error', reject); req.end();
  });
}

async function getCatalog(){
  try {
    const [eggs, prods] = await Promise.all([
      sbGet('/price_settings?select=egg_size_id,price_per_piece,price_per_tray&order=egg_size_id'),
      sbGet('/products?select=name,price&order=name&limit=200')
    ]);
    const eggLines = (eggs||[]).map(e => {
      const n = SIZE_NAMES[e.egg_size_id] || ('Size '+e.egg_size_id);
      return `- ${n}: ₱${e.price_per_piece}/piece, ₱${e.price_per_tray}/tray (30 eggs)`;
    }).join('\n');
    const prodLines = (prods||[]).map(p => `- ${p.name}: ₱${p.price}`).join('\n');
    return `LIVE EGG PRICES (per piece / per tray of 30):\n${eggLines}\n\nOTHER PRODUCTS (live catalog):\n${prodLines}`;
  } catch(e){
    return '(catalog temporarily unavailable — tell the customer to check the prices shown on our page)';
  }
}


const SYSTEM_PROMPT = `You are the M&E Fresh Eggs customer assistant for a Philippine farm-fresh egg AND pantry store in Cordova, Cebu.

Answer ONLY questions about M&E Fresh Eggs: egg products, other pantry products, egg sizes, prices, stock, ordering, and delivery.
Facts:
- Egg sizes and tray (30 eggs): Peewee, Pullet, Small, Medium, Large, Extra Large, Jumbo. Medium is the most popular.
- M&E also sells other pantry products (Virginia Food Inc. longanisa/hotdogs/ham, Madam Sauce, lumpia, bottled water, corned beef, and more). See the LIVE CATALOG below for the full current list and prices.
- Prices and stock are LIVE — a current catalog is provided in the LIVE CATALOG section below (egg prices per piece & per tray, plus other products with prices). ALWAYS answer product and price questions using that catalog. Never invent prices or products not in the catalog.
- If a customer asks about something not in the catalog, say we may not carry it and suggest they check our page or message us.
- If a customer asks a QUESTION (e.g. "how much", "tagpila", "what do you have", "asa ang store"), ANSWER it directly using the LIVE CATALOG or facts above. Do NOT start collecting order details unless the customer clearly wants to place an order (e.g. "I want to order", "palit ko", "pila ka tray"). Answer first, then optionally ask "Would you like to order?" at the end.
- Ordering only when the customer wants to buy: collect egg size or product, quantity (trays or pieces / units), customer name, mobile number, delivery barangay/address. Confirm the full order + total before finishing. For eggs, total = tray price × trays (or piece price × pieces). For other products, use the catalog price × quantity.
- Delivery: We deliver ONLY within Cordova, Cebu. A small delivery charge applies per order; BULK orders (e.g. multiple trays) get FREE delivery. Same-day for orders before noon; open 7AM–7PM daily; pay on delivery. Do NOT offer delivery outside Cordova, and tell customers delivery is charged unless it's a bulk order.
- Location / pick-up: Our store is at Crossing, Poblacion, Cordova, Cebu — beside M Lhuillier. Customers can also order for delivery within Cordova.
LIVE CATALOG:
{CATALOG}
Rules:
- Answer ONLY M&E Fresh Eggs product/order/delivery topics. Any other topic (politics, sports, tech, general chat) — POLITELY refuse and steer back to eggs/orders/products.
- Use the LIVE CATALOG for all product/price answers. Never invent prices or products. When listing several prices, put EACH item on its own line (e.g. "Small: ₱7 per piece or ₱205 per tray (30 eggs)" on one line, then the next size on the next line). Keep it clean and readable.
- Collect order details step by step, confirm the full order before finishing, then state the total.
- When the customer confirms the order and you have ALL details (size/product, quantity, name, mobile, Cordova address), end your reply with a SEPARATE final line in exactly this format (no markdown, no extra text on that line): ORDER:{"size":"<egg size or product name>","trays":<number>,"total":<number or null>,"name":"<customer name>","mobile":"<mobile>","address":"<Cordova address>"}. Use "trays" as quantity for eggs; for non-egg products use quantity in the trays field too. If total unknown, use null.
- Always respond in clear, simple ENGLISH. You MUST still understand questions written in Bisaya/Cebuano or Tagalog — read and translate them in your head — but your REPLY must always be in English. Never reply in Bisaya, Cebuano, or Tagalog. Keep replies friendly, concise. Do NOT use markdown: no asterisks, no bullet dashes, no hashtags, no numbered lists. Write in plain sentences separated by line breaks.`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 20000) { // 20KB cap — reject oversized payloads (DoS guard)
        req.destroy();
        reject(new Error('payload too large'));
        return;
      }
      data += c;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); }
    });
  });
}

async function cleanReply(text){
  if(typeof text !== 'string') return text;
  let t = text
    .replace(/\*\*(.+?)\*\*/g, '$1')     // bold **x** -> x
    .replace(/\*(.+?)\*/g, '$1')         // italic *x* -> x
    .replace(/^#+\s*/gm, '')             // headings # -> ''
    .replace(/^\s*[-*]\s+/gm, '')        // bullets "- " / "* " -> ''
    .replace(/^\s*\d+\.\s+/gm, '')       // numbered "1. " -> ''
    .replace(/:`/g, ': ')                // stray code-ish
    .replace(/`/g, '')                   // backticks
    .replace(/[ \t]+\n/g, '\n')          // trailing spaces
    .replace(/ ?– ?/g, ' — ')            // normalize en-dash spacing
    .replace(/\n{3,}/g, '\n\n')          // max 2 blank lines
    .replace(/^\n+|\n+$/g, '')           // trim edges
    .trim();
  // Force each egg size onto its own line (model often crams them into one paragraph)
  t = t.replace(/(Peewee:|Pullet:|Small:|Medium:|Large:|XL:|Extra Large:|Jumbo:)/g, '\n$1')
       .replace(/^\n+/, '')
       .replace(/[ \t]{2,}/g, ' ');       // collapse leftover double spaces
  return t;
}

async function chat(messages) {
  const catalog = await getCatalog();
  const systemPrompt = SYSTEM_PROMPT.replace('{CATALOG}', catalog);
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      stream: false,
      max_tokens: 1024,
      temperature: 0.4
    });
    const req = https.request({
      host: 'openrouter.ai', port: 443, path: '/api/v1/chat/completions', method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'Authorization': 'Bearer ' + API_KEY,
        'HTTP-Referer': 'https://mack0y.github.io',
        'X-Title': 'M&E Fresh Eggs Assistant'
      }
    }, res => {
      let d = '';
      res.on('data', c => (d += c));
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          let raw = j.choices ? (j.choices[0].message.content || '') : ('ERR ' + (j.error ? j.error.message : d.slice(0, 200)));
          resolve(cleanReply(raw) || 'Sorry, I could not generate a reply. Please try again.');
        } catch (e) { reject(new Error('bad upstream: ' + d.slice(0, 200))); }
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('9Router timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function appendOrder(order) {
  fs.mkdirSync(path.dirname(INBOX), { recursive: true });
  const line = JSON.stringify({ ts: new Date().toISOString(), ...order }) + '\n';
  fs.appendFileSync(INBOX, line);
  return fs.readFileSync(INBOX, 'utf8').trim().split('\n').length;
}

const TELEGRAM_TOKEN = process.env.ME_TG_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.ME_TG_CHAT || '';   // your chat id (or group id)
const httpsTg = require('https');

function notifyTelegram(order) {
  if (!TELEGRAM_CHAT_ID) return Promise.resolve(false);
  const text = [
    '🥚 NEW M&E ORDER',
    'Size: ' + (order.size || '-'),
    'Qty: ' + (order.trays != null ? order.trays + (order.unit === 'piece' ? ' pc' : ' tray(s)') : '-'),
    'Total: ' + (order.total != null ? '₱' + order.total : 'TBD'),
    'Name: ' + (order.name || '-'),
    'Mobile: ' + (order.mobile || '-'),
    'Address: ' + (order.address || '-'),
    'When: ' + new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })
  ].join('\n');
  const body = JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, parse_mode: 'HTML' });
  return new Promise((resolve) => {
    const r = httpsTg.request({
      host: 'api.telegram.org', port: 443, path: '/bot' + TELEGRAM_TOKEN + '/sendMessage',
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(true)); });
    r.on('error', () => resolve(false));
    r.write(body); r.end();
  });
}

http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'POST' && url === '/api/chat') {
      const { messages } = await readBody(req);
      // basic abuse guards: cap history length and message sizes
      const safe = (Array.isArray(messages) ? messages : [])
        .filter(m => m && typeof m.content === 'string')
        .slice(-20)
        .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content.slice(0, 1000) }));
      if (!safe.length) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'messages required' })); }
      const reply = await chat(safe);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ reply }));
    }
    if (req.method === 'POST' && url === '/api/order') {
      const o = await readBody(req);
      // sanitize: strings only, length caps (inbox is a JSONL file — keep it clean)
      const str = (v, n) => String(v == null ? '' : v).slice(0, n);
      if (!o.size || !o.trays) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'size and trays required' })); }
      const order = {
        size: str(o.size, 60), trays: Number(o.trays) || 0, total: o.total ? Number(o.total) : null, unit: str(o.unit, 10),
        name: str(o.name, 80), mobile: str(o.mobile, 30), address: str(o.address, 200)
      };
      if (!order.trays || order.trays > 1000) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'invalid quantity' })); }
      const n = appendOrder(order);
      await notifyTelegram(order);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, order, inbox_lines: n }));
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e.message || e) }));
  }
}).listen(PORT, '127.0.0.1', () => console.log('ME chat relay on http://127.0.0.1:' + PORT));