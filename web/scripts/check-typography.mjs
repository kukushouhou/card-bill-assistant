import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const failures = [];
const themeSize = value => /var\(--(?:ant-font-size(?:-[\w-]+)?|font-size|adm-font-size(?:-[\w-]+)?)\b/.test(value);
function check(file) {
  const source = fs.readFileSync(file, 'utf8');
  const report = (position, message) => failures.push(`${path.relative(root, file)}:${source.slice(0, position).split('\n').length} ${message}`);
  if (file.endsWith('.css')) {
    for (const match of source.matchAll(/(?:^|[;{\n])\s*(font-size|font|--(?:ant-|adm-)?font-size(?:-[\w-]+)?)\s*:\s*([^;}]+)/g)) {
      const value = match[2].replace(/\s*!important\s*$/, '').trim();
      if (!['inherit', 'unset', 'revert'].includes(value) && !themeSize(value)) report(match.index, '文字字号必须使用 Ant Design 主题字级或继承。');
    }
    for (const rule of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = rule[1];
      if (selector.includes('cards-palette-dot')) continue; // 纯色块选色器不承载文字。
      // 只检查实际承载文字的目标，不将其内部的装饰圆点算作文字控件。
      const targets = selector.split(',').map(part => part.trim().split(/\s+/).at(-1) ?? '');
      const control = targets.some(target => /\.(?:ant-btn|adm-button|ant-segmented-item-label|ant-select-selector|ant-input|ant-radio-button-wrapper|dm-(?:tag|hero-pill|mini-btn|mini-select|restore-pill))\b/.test(target));
      const chart = targets.some(target => /\.(?:dashboard-donut-chart|dm-pct-col)\b/.test(target));
      if (!control && !chart) continue;
      for (const declaration of rule[2].matchAll(/(?:^|;)\s*((?:min-|max-)?height|width)\s*:\s*([^;]+)/g)) {
        if (declaration[1] === 'width' && !chart) continue;
        if (/^\s*\d+(?:\.\d+)?px(?:\s*!important)?\s*$/.test(declaration[2])) report(rule.index, '文字控件和环形图尺寸必须消费主题变量或随内容伸展，不能写死像素高度。');
      }
    }
    return;
  }
  const ast = parseAst(source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' });
  function visit(node) {
    if (['Property', 'ObjectProperty', 'VariableDeclarator', 'JSXAttribute'].includes(node.type)) {
      const key = node.key ?? node.id ?? node.name;
      const name = key?.name ?? key?.value;
      if (/^(?:font|fontSize(?:SM|LG|XL|Heading[1-5])?|labelFontSize|axisFontSize)$/.test(name)) {
        let value = node.init ?? node.value;
        if (value?.type === 'JSXExpressionContainer') value = value.expression;
        if (value && ['Literal', 'NumericLiteral', 'StringLiteral'].includes(value.type)) {
          if (typeof value.value === 'number' || (typeof value.value === 'string' && !themeSize(value.value) && value.value !== 'inherit')) report(node.start, '禁止固定文字字号，请读取主题参数。');
        }
      }
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(child => { if (child?.type) visit(child); });
      else if (value?.type) visit(value);
    }
  }
  visit(ast);
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    // 保持有许可证的上游组件原文；业务页面不得放入此目录规避规范。
    if (entry.isDirectory()) { if (entry.name !== 'BorderGlow') walk(file); }
    else if (/\.(css|tsx?)$/.test(file) && !/\.test\./.test(file)) check(file);
  }
}
walk(root);
if (failures.length) { console.error(failures.join('\n')); process.exitCode = 1; }
else console.log('全站字级与控件尺寸规范检查通过');
