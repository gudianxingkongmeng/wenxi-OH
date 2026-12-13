#!/usr/bin/env node
/**
 * 搜索规则健康检查（对应 docs/rule-search.md）。
 *
 * 用法：
 *   node tools/check-search-rules.mjs                 # 只打印报告
 *   node tools/check-search-rules.mjs --write         # 把明确失效的规则 enabled 写为 false（= 未验证）
 *   node tools/check-search-rules.mjs --write --disable-unknown \
 *     --keep pansou,xiaobaipan,0cili,btlm            # 严格模式：超时也标未验证，白名单除外
 *   node tools/check-search-rules.mjs --keyword 电影 --timeout 10000 --concurrency 8
 *   node tools/check-search-rules.mjs --report docs/search-rule-health.md
 *
 * 判定口径：
 *   dead    = HTTP 4xx / 域名不存在 / 证书过期 / 命中 stopIf / 登录激活页 / 反爬 / JSON 接口变 HTML / 正文过短
 *   unknown = 超时 / 连接失败 / 5xx / 429（默认标为可用，--disable-unknown 时标未验证）
 *   warn    = 200 但按 list 选择器/路径没匹配到任何节点（标为可用，人工判断）
 *   ok      = 正常返回
 * 只对 dead（以及可选 unknown）执行 --write，规则本体不删除。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import dns from 'node:dns';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 本机 IPv6 常不可用，Node 默认会先试 AAAA 导致整站超时；强制 IPv4 优先。
dns.setDefaultResultOrder('ipv4first');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// 规则已改为在线维护（https://github.com/gudianxingkongmeng/wenxi-OH），
// 默认拉取在线规则组；--file 指定本地 JSON（数组或 {rules:[...]}）以便离线体检并回写。
const OFFICIAL_URL =
  'https://raw.githubusercontent.com/gudianxingkongmeng/wenxi-OH/main/rules/search-rules.json';
const RULE_DIR = join(root, 'harmony-app/entry/src/main/resources/rawfile/search-rules');

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const KEYWORD = argValue('--keyword', '电影');
const TIMEOUT = Number(argValue('--timeout', '10000'));
const CONCURRENCY = Number(argValue('--concurrency', '8'));
const WRITE = args.includes('--write');
const DISABLE_UNKNOWN = args.includes('--disable-unknown');
const KEEP = new Set(argValue('--keep', '').split(',').map((s) => s.trim()).filter(Boolean));
const REPORT = argValue('--report', '');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function template(text, ctx) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/\$\{keyword\}/g, ctx.keyword)
    .replace(/\$\{keywordRaw\}/g, ctx.keywordRaw)
    .replace(/\$\{page\}/g, String(ctx.page))
    .replace(/\$\{baseUrl\}/g, ctx.baseUrl)
    .replace(/\$\{detailUrl\}/g, '')
    .replace(/\$\{title\}/g, '')
    .replace(/\$\{pass\}/g, '')
    .replace(/\$\{otherInfo\}/g, '');
}

function buildValue(value, ctx) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    if (value === '${page}') return ctx.page;
    return template(value, ctx);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((v) => buildValue(v, ctx));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = buildValue(v, ctx);
    return out;
  }
  return null;
}

function buildBody(bodySpec, ctx) {
  if (!bodySpec) return { body: undefined, contentType: '' };
  const type = bodySpec.type || 'json';
  if (bodySpec.data) {
    if (type === 'json') {
      return { body: JSON.stringify(buildValue(bodySpec.data, ctx)), contentType: 'application/json' };
    }
    if (type === 'form') {
      const parts = Object.entries(bodySpec.data).map(([k, v]) =>
        encodeURIComponent(k) + '=' + encodeURIComponent(String(buildValue(v, ctx))));
      return { body: parts.join('&'), contentType: 'application/x-www-form-urlencoded' };
    }
  }
  return { body: template(bodySpec.raw || '', ctx), contentType: '' };
}

function readPath(root, path) {
  let cur = root;
  for (const part of String(path || '').split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = Array.isArray(cur) ? cur[Number(part)] : cur[part];
  }
  return cur;
}

function selectorToken(selector) {
  const last = selector.split(/[\s>]+/).filter(Boolean).pop() || '';
  let m = last.match(/\.([\w-]+)/);
  if (m) return { type: 'class', value: m[1] };
  m = last.match(/#([\w-]+)/);
  if (m) return { type: 'id', value: m[1] };
  const tag = last.replace(/[#.[].*$/, '');
  if (tag) return { type: 'tag', value: tag };
  return null;
}

function roughMatches(text, step) {
  const list = step.list || {};
  if ((step.response?.type || 'html') === 'json') {
    try {
      const rootObj = JSON.parse(text);
      const path = list.path || '';
      const arr = path ? readPath(rootObj, path) : null;
      if (Array.isArray(arr)) return arr.length;
      for (const key of ['data', 'list', 'items', 'result', 'records', 'rows']) {
        const v = rootObj?.[key];
        if (Array.isArray(v)) return v.length;
      }
      return 0;
    } catch {
      return 0;
    }
  }
  if (!list.selector) return -1;
  const token = selectorToken(list.selector);
  if (!token) return -1;
  if (token.type === 'class') {
    return (text.match(new RegExp('class="[^"]*\\b' + token.value + '\\b', 'gi')) || []).length;
  }
  if (token.type === 'id') {
    return (text.match(new RegExp('id="' + token.value + '"', 'gi')) || []).length;
  }
  return (text.match(new RegExp('<' + token.value + '[\\s>]', 'gi')) || []).length;
}

function detectChallenge(text, step) {
  if (/crypto-js\.min\.js|id="ori"|document\.write\(unescape/i.test(text)) {
    return 'JS 加密/反爬页（需执行脚本）';
  }
  if (/just a moment|cf-chl|cf-challenge|captcha|人机验证|安全验证|访问验证/i.test(text)) {
    return '反爬/验证页';
  }
  const respType = step.response?.type || 'html';
  if (respType === 'json' && text.trim().startsWith('<')) {
    return '接口返回 HTML（已变更或被拦截）';
  }
  const title = text.match(/<title>([^<]*)<\/title>/i);
  if (title && /(登录|激活|login|sign in)/i.test(title[1])) {
    return '需要登录/激活：' + title[1].trim();
  }
  return '';
}

async function attemptRule(rule) {
  const started = Date.now();
  const key = rule.key || '(no key)';
  const name = rule.name || '';
  const kind = rule.kind || 'disk';
  const ctx = {
    keyword: encodeURIComponent(KEYWORD),
    keywordRaw: KEYWORD,
    page: 1,
    baseUrl: rule.baseUrl || ''
  };
  const search = rule.search;
  const out = { key, name, kind, status: 'dead', http: 0, ms: 0, bytes: 0, matches: -1, note: '' };
  if (!search || !search.request || !search.request.path) {
    out.note = '规则缺少 search.request.path';
    return out;
  }
  const request = search.request;
  const method = (request.method || 'GET').toUpperCase();
  const rawPath = template(request.path, ctx);
  let url;
  try {
    url = /^https?:\/\//i.test(rawPath) ? rawPath : new URL(rawPath, ctx.baseUrl).toString();
  } catch {
    out.note = 'URL 拼接失败: ' + rawPath;
    return out;
  }
  const headers = { 'user-agent': UA };
  for (const [k, v] of Object.entries(request.headers || {})) {
    headers[k.toLowerCase()] = template(String(v), ctx);
  }
  const { body, contentType } = buildBody(request.body, ctx);
  if (contentType && !headers['content-type']) headers['content-type'] = contentType;

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT)
    });
    const text = await response.text();
    out.http = response.status;
    out.bytes = text.length;
    out.ms = Date.now() - started;
    out.matches = roughMatches(text, search);
    const stopIf = search.stopIf ? template(search.stopIf, ctx) : '';
    const challenge = detectChallenge(text, search);
    if (response.status >= 500 || response.status === 429) {
      out.status = 'unknown';
      out.note = 'HTTP ' + response.status + '（服务端/限流，保留启用，稍后重试）';
    } else if (response.status >= 400) {
      out.status = 'dead';
      out.note = 'HTTP ' + response.status;
    } else if (stopIf && text.includes(stopIf)) {
      out.status = 'dead';
      out.note = '需要登录（命中 stopIf）';
    } else if (challenge) {
      out.status = 'dead';
      out.note = challenge;
    } else if (text.length < 400) {
      out.status = 'dead';
      out.note = '正文过短（' + text.length + ' 字节）';
    } else if (out.matches === 0) {
      out.status = 'warn';
      out.note = '页面正常，但选择器/路径没匹配到结果';
    } else {
      out.status = 'ok';
    }
  } catch (error) {
    const cause = error?.cause?.code || '';
    out.ms = Date.now() - started;
    out.status = 'unknown';
    out.note = error?.name === 'TimeoutError'
      ? '超时（保留启用，稍后重试）'
      : (cause ? cause + ' · ' + (error.cause?.message || '') : (error?.message || String(error)));
    const definitive = [
      'ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID', 'SELF_SIGNED_CERT_IN_CHAIN'
    ];
    for (const code of definitive) {
      if (cause === code) {
        out.status = 'dead';
        break;
      }
    }
  }
  return out;
}

function statusRank(status) {
  return status === 'ok' ? 3 : status === 'warn' ? 2 : status === 'unknown' ? 1 : 0;
}

/** 网络类失败重试一次，减少站点抖动造成的误判。 */
async function runRule(rule) {
  let best = await attemptRule(rule);
  if (best.status === 'unknown') {
    await new Promise((r) => setTimeout(r, 800));
    const second = await attemptRule(rule);
    if (statusRank(second.status) >= statusRank(best.status) &&
      (statusRank(second.status) > statusRank(best.status) || second.bytes >= best.bytes)) {
      best = second;
    }
  }
  return best;
}

async function pool(items, size, worker) {
  const results = new Array(items.length);
  let index = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (true) {
      const i = index++;
      if (i >= items.length) return;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return results;
}

function pad(text, width) {
  const s = String(text ?? '');
  return s + ' '.repeat(Math.max(0, width - s.length));
}

function printTable(rows) {
  const widths = [18, 22, 7, 6, 8, 10, 6];
  console.log(
    pad('key', widths[0]) + pad('name', widths[1]) + pad('kind', widths[2]) +
    pad('状态', widths[3]) + pad('HTTP', widths[4]) + pad('耗时ms', widths[5]) +
    pad('字节', widths[6]) + '说明'
  );
  for (const r of rows) {
    console.log(
      pad(r.key, widths[0]) + pad(r.name, widths[1]) + pad(r.kind, widths[2]) +
      pad(r.status, widths[3]) + pad(r.http || '-', widths[4]) + pad(r.ms, widths[5]) +
      pad(r.bytes, widths[6]) + r.note
    );
  }
}

function writeReport(rows, path) {
  const ok = rows.filter((r) => r.status === 'ok').length;
  const warn = rows.filter((r) => r.status === 'warn').length;
  const unknown = rows.filter((r) => r.status === 'unknown').length;
  const dead = rows.filter((r) => r.status === 'dead').length;
  const lines = [];
  lines.push('# 搜索规则健康检查');
  lines.push('');
  lines.push('- 时间：' + new Date().toISOString());
  lines.push('- 关键词：`' + KEYWORD + '`');
  lines.push('- 结果：ok ' + ok + ' / warn ' + warn + ' / unknown ' + unknown + ' / dead ' + dead);
  lines.push('- 本次策略：' + (WRITE ? '写回 enabled（体检通过标记）' : '仅报告') +
    (DISABLE_UNKNOWN ? '，unknown 也标未验证' : '，unknown 标为可用') +
    (KEEP.size > 0 ? '；keep 白名单：' + Array.from(KEEP).join('、') : ''));
  lines.push('');
  lines.push('| key | 名称 | 类型 | 状态 | 处置 | HTTP | 耗时 | 字节 | 说明 |');
  lines.push('|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    let action = '不变';
    if (KEEP.has(r.key)) {
      action = 'keep 可用';
    } else if (r.status === 'dead') {
      action = '未验证';
    } else if (r.status === 'unknown') {
      action = DISABLE_UNKNOWN ? '未验证' : '可用';
    } else {
      action = '可用';
    }
    lines.push('| `' + r.key + '` | ' + r.name + ' | ' + r.kind + ' | ' + r.status +
      ' | ' + action + ' | ' + (r.http || '-') + ' | ' + r.ms + 'ms | ' + r.bytes + ' | ' + (r.note || '') + ' |');
  }
  lines.push('');
  lines.push('> dead = 明确失效（404/410、域名不存在、证书过期、需要登录、反爬/JS 挑战、JSON 接口返回 HTML）。');
  lines.push('> unknown = 超时/网络抖动/限流，不等于永久失效；用 `--disable-unknown` 时才会停用。');
  lines.push('> warn = 页面正常但选择器没匹配到结果，保留启用，需人工确认。');
  lines.push('> 应用内「规则」页可以随时重新启用任何一条。');
  lines.push('');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join('\n'), 'utf8');
}

const FILE_ARG = argValue('--file', '');
const loaded = [];
if (FILE_ARG.length > 0) {
  const path = resolve(root, FILE_ARG);
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.rules) ? parsed.rules : []);
  loaded.push({ file: FILE_ARG, path, list });
} else {
  const response = await fetch(OFFICIAL_URL);
  if (!response.ok) {
    console.error('拉取在线规则失败：HTTP ' + response.status + ' ' + OFFICIAL_URL);
    process.exit(1);
  }
  const parsed = JSON.parse(await response.text());
  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.rules) ? parsed.rules : []);
  loaded.push({ file: 'search-rules.json', path: '', list });
}
const all = loaded.flatMap((f) => f.list.map((rule) => ({ file: f.file, rule })));

console.log('健康检查：关键词=' + KEYWORD + '，规则=' + all.length + '，并发=' + CONCURRENCY +
  '，超时=' + TIMEOUT + 'ms');
const results = await pool(all, CONCURRENCY, async (item) => {
  const result = await runRule(item.rule);
  process.stdout.write(result.status === 'ok' ? '.' : result.status === 'warn' ? '!' : 'x');
  return { ...item, result };
});
process.stdout.write('\n\n');
printTable(results.map((r) => r.result));

const ok = results.filter((r) => r.result.status === 'ok').length;
const warn = results.filter((r) => r.result.status === 'warn').length;
const unknown = results.filter((r) => r.result.status === 'unknown').length;
const dead = results.filter((r) => r.result.status === 'dead').length;
console.log('\n汇总：ok ' + ok + ' / warn ' + warn + ' / unknown ' + unknown + ' / dead ' + dead);

if (REPORT) {
  writeReport(results.map((r) => r.result), resolve(root, REPORT));
  console.log('报告写入 ' + REPORT);
}

if (WRITE) {
  if (loaded.every((f) => f.path.length === 0)) {
    console.log('在线规则组不会自动回写，请先下载到本地再用 --file 指定路径。');
  }
  const statusByKey = new Map();
  for (const r of results) {
    statusByKey.set(r.result.key, r.result.status);
  }
  let changed = 0;
  for (const file of loaded) {
    let dirty = false;
    for (const rule of file.list) {
      const status = statusByKey.get(rule.key);
      let target = rule.enabled !== false;
      let reason = '';
      if (KEEP.has(rule.key)) {
        target = true;
        reason = 'keep 白名单';
      } else if (status === 'dead') {
        target = false;
        reason = '明确失效';
      } else if (status === 'unknown' && DISABLE_UNKNOWN) {
        target = false;
        reason = '超时/网络失败（--disable-unknown）';
      } else if (status === 'ok' || status === 'warn') {
        target = true;
        reason = '本次检测正常';
      }
      if (rule.enabled !== target) {
        rule.enabled = target;
        dirty = true;
        changed++;
        console.log('  ' + (target ? 'enable ' : 'disable ') + file.file + ' / ' + rule.key + '：' + reason);
      }
    }
    if (dirty && file.path.length > 0) {
      writeFileSync(file.path, JSON.stringify(file.list, null, 2) + '\n', 'utf8');
    }
  }
  console.log('已更新 ' + changed + ' 条规则的 enabled');
}
process.exit(0);
