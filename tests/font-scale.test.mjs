import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const dir = new URL('../src/', import.meta.url);
async function stylesheets() {
  const names = (await readdir(dir)).filter(name => name.endsWith('.css')).sort();
  return Promise.all(names.map(async name => [name, await readFile(new URL(name, dir), 'utf8')]));
}

// 字号设置的前提是整套字号都是相对单位：只要有一处写死 px，那一处就不再跟随
// 系统字号，也不受「偏好设置 → 字号」影响，而且很难被肉眼发现。
test('样式表里没有写死的 px 字号，否则该处不再跟随系统与用户设置', async () => {
  const offenders = [];
  for (const [name, css] of await stylesheets()) {
    for (const [index, line] of css.split('\n').entries()) {
      // font-size 和 font 简写都会设定字号。只查 font-size 会漏掉
      // `font:12px/1.8 monospace` 这种写法——.json-editor 当初正是这样漏网的。
      const hit = line.match(/font-size:\s*[0-9.]+px/) || line.match(/(?:^|[\s;{])font:[^;}]*?[0-9.]+px/);
      if (hit) offenders.push(`${name}:${index + 1}  ${hit[0].trim()}`);
    }
  }
  assert.deepEqual(offenders, [], '这些声明需要改成 rem（1rem = 浏览器默认字号）');
});
test('所有 font-size 都用 rem 或继承，没有其他绝对单位', async () => {
  const allowed = /^(?:[0-9.]+rem|inherit|unset|revert|var\(--[a-z-]+\)|calc\(100% \* var\(--font-scale, 1\)\))$/;
  const offenders = [];
  for (const [name, css] of await stylesheets()) {
    for (const match of css.matchAll(/font-size:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      if (!allowed.test(value)) offenders.push(`${name}  font-size:${value}`);
    }
    // 同样检查 font 简写：它的字号部分必须是 rem，或整条是 inherit
    for (const match of css.matchAll(/(?:^|[\s;{])font:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      if (value === 'inherit') continue;
      if (!/^[0-9.]+rem[/\s]/.test(value)) offenders.push(`${name}  font:${value}`);
    }
  }
  assert.deepEqual(offenders, []);
});
test('根字号按 --font-scale 缩放浏览器默认字号，而不是替换它', async () => {
  const css = await readFile(new URL('styles.css', dir), 'utf8');
  const rule = css.match(/html\s*\{[^}]*\}/);
  assert.ok(rule, 'styles.css 必须有 html 规则，否则字号设置无处生效');
  assert.match(rule[0], /font-size:\s*calc\(100% \* var\(--font-scale, 1\)\)/);
  // 100% 而不是固定 px：百分比相对浏览器默认字号解析，手机系统的文字大小设置
  // 正是通过它生效的。写成 16px 会把系统设置覆盖掉。
  assert.doesNotMatch(rule[0], /font-size:\s*[0-9.]+px/);
  // 默认值 1 保证没有设置过的账号拿到的就是系统字号
  assert.match(rule[0], /var\(--font-scale,\s*1\)/);
});
test('换算没有改变默认档位下的字号：每个 rem 值都还原成原来的整数或半像素', async () => {
  const sizes = new Set();
  for (const [, css] of await stylesheets()) {
    for (const match of css.matchAll(/font-size:\s*([0-9.]+)rem/g)) sizes.add(Number(match[1]));
  }
  assert.ok(sizes.size > 20, '样式表里应有成规模的字号层级');
  for (const rem of sizes) {
    const px = rem * 16;
    assert.ok(Math.abs(px * 2 - Math.round(px * 2)) < 1e-9, `${rem}rem 还原为 ${px}px，不是原设计的半像素刻度`);
    assert.ok(px >= 6 && px <= 64, `${rem}rem 还原为 ${px}px，超出合理字号范围`);
  }
});
