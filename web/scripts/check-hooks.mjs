import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '../src');

const HOOK_RE = /^use[A-Z]/;
const COMPONENT_OR_HOOK_RE = /^(?:[A-Z]|use[A-Z])/;
const COMPONENT_WRAPPER_RE = /^(?:memo|forwardRef)$/;

function isValidHookHostName(name) {
  return typeof name === 'string' && COMPONENT_OR_HOOK_RE.test(name);
}

function unwrapTsExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'ParenthesizedExpression')
  ) {
    cur = cur.expression;
  }
  return cur;
}

function isReactWrapperCall(rawNode) {
  const node = unwrapTsExpr(rawNode);
  if (!node || node.type !== 'CallExpression') return false;
  const callee = unwrapTsExpr(node.callee);
  if (callee?.type === 'Identifier' && COMPONENT_WRAPPER_RE.test(callee.name)) return true;
  if (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property?.type === 'Identifier' &&
    COMPONENT_WRAPPER_RE.test(callee.property.name)
  ) {
    return true;
  }
  return false;
}

function unwrapHookHostFn(rawExpr) {
  const expr = unwrapTsExpr(rawExpr);
  if (!expr) return null;
  if (isFunctionLike(expr)) return expr;
  if (isReactWrapperCall(expr) && expr.arguments?.length > 0) {
    return unwrapHookHostFn(expr.arguments[0]);
  }
  return null;
}

function isHookCall(node) {
  const target = node?.type === 'ChainExpression' ? node.expression : node;
  if (!target || target.type !== 'CallExpression') return null;
  const optional = node?.type === 'ChainExpression' || Boolean(target.optional) || Boolean(target.callee?.optional);
  const callee = unwrapTsExpr(target.callee);
  if (callee?.type === 'Identifier' && HOOK_RE.test(callee.name)) {
    return { name: callee.name, optional };
  }
  if (
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property?.type === 'Identifier' &&
    HOOK_RE.test(callee.property.name)
  ) {
    const objName = callee.object?.type === 'Identifier' ? callee.object.name : 'obj';
    return { name: `${objName}.${callee.property.name}`, optional };
  }
  if (callee?.type === 'ConditionalExpression') {
    const c1 = unwrapTsExpr(callee.consequent);
    const c2 = unwrapTsExpr(callee.alternate);
    const n1 = c1?.type === 'Identifier' && HOOK_RE.test(c1.name) ? c1.name : null;
    const n2 = c2?.type === 'Identifier' && HOOK_RE.test(c2.name) ? c2.name : null;
    if (n1 || n2) return { name: n1 ?? n2, optional: true };
  }
  return null;
}

function isFunctionLike(node) {
  return (
    node != null &&
    (node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression')
  );
}

function collectFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, acc);
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.test.tsx') &&
      !entry.name.endsWith('.d.ts')
    ) {
      acc.push(full);
    }
  }
  return acc;
}

function buildLineStarts(code) {
  const starts = [0];
  for (let i = 0; i < code.length; i++) {
    if (code.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(starts, offset = 0) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return { line: hi + 1, col: offset - starts[hi] + 1 };
}

function eachChild(node, cb) {
  if (!node || typeof node !== 'object') return;
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item.type === 'string') cb(item);
      }
    } else if (val && typeof val.type === 'string') {
      cb(val);
    }
  }
}

function collectValidHookHosts(ast) {
  const validHosts = new WeakSet();

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') {
      if (isValidHookHostName(node.id?.name)) validHosts.add(node);
    }
    if (isReactWrapperCall(node)) {
      const fn = unwrapHookHostFn(node.arguments?.[0]);
      if (fn) validHosts.add(fn);
    }
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && isValidHookHostName(node.id.name)) {
      const fn = unwrapHookHostFn(node.init);
      if (fn) validHosts.add(fn);
    }
    if (node.type === 'ExportDefaultDeclaration') {
      const fn = unwrapHookHostFn(node.declaration);
      if (fn && (!fn.id?.name || isValidHookHostName(fn.id.name))) validHosts.add(fn);
    }
    if (node.type === 'Property' && !node.computed && node.key?.type === 'Identifier' && isValidHookHostName(node.key.name)) {
      const fn = unwrapHookHostFn(node.value);
      if (fn) validHosts.add(fn);
    }
    eachChild(node, walk);
  }

  walk(ast);
  return validHosts;
}

function checkFunctionBody(fnNode, validHosts, file, starts, violations) {
  if (!fnNode.body) return;
  const isValidHost = validHosts.has(fnNode);
  const isAsyncOrGenerator = Boolean(fnNode.async || fnNode.generator);
  let seenEarlyExit = false;
  let firstExitLine = null;

  function visit(node, inConditional) {
    if (!node || typeof node !== 'object') return;
    if (node !== fnNode && isFunctionLike(node)) {
      checkFunctionBody(node, validHosts, file, starts, violations);
      return;
    }

    const hookCall = isHookCall(node);
    if (hookCall) {
      const { line, col } = offsetToLineCol(starts, node.start);
      if (isAsyncOrGenerator) {
        violations.push({
          file,
          line,
          col,
          hookName: hookCall.name,
          reason: '禁止在 async 或生成器函数内调用 Hook',
        });
      } else if (!isValidHost) {
        violations.push({
          file,
          line,
          col,
          hookName: hookCall.name,
          reason: '在普通函数/回调内调用 Hook（仅允许在 PascalCase 组件或 use* Hook 顶层调用）',
        });
      } else if (hookCall.optional) {
        violations.push({
          file,
          line,
          col,
          hookName: hookCall.name,
          reason: '禁止通过可选链（?.）条件调用 Hook',
        });
      } else if (inConditional) {
        violations.push({
          file,
          line,
          col,
          hookName: hookCall.name,
          reason: '在条件/循环/异常/短路分支内调用 Hook',
        });
      } else if (seenEarlyExit) {
        violations.push({
          file,
          line,
          col,
          hookName: hookCall.name,
          reason: `在提前 return/throw（第 ${firstExitLine} 行）之后调用 Hook`,
        });
      }
      if (node.type === 'ChainExpression') {
        const expr = node.expression;
        if (expr?.callee) visit(expr.callee, inConditional);
        if (expr?.arguments) {
          for (const arg of expr.arguments) visit(arg, inConditional);
        }
        return;
      }
    }

    if (
      node.type === 'ReturnStatement' ||
      node.type === 'ThrowStatement' ||
      node.type === 'AwaitExpression' ||
      ((node.type === 'BreakStatement' || node.type === 'ContinueStatement') && Boolean(node.label))
    ) {
      eachChild(node, (child) => visit(child, inConditional));
      if (!seenEarlyExit) {
        seenEarlyExit = true;
        firstExitLine = offsetToLineCol(starts, node.start).line;
      }
      return;
    }

    if (node.type === 'IfStatement') {
      visit(node.test, inConditional);
      visit(node.consequent, true);
      if (node.alternate) visit(node.alternate, true);
      return;
    }

    if (node.type === 'ConditionalExpression') {
      visit(node.test, inConditional);
      visit(node.consequent, true);
      visit(node.alternate, true);
      return;
    }

    if (node.type === 'LogicalExpression') {
      visit(node.left, inConditional);
      visit(node.right, true);
      return;
    }

    if (
      node.type === 'SwitchStatement' ||
      node.type === 'ForStatement' ||
      node.type === 'ForInStatement' ||
      node.type === 'ForOfStatement' ||
      node.type === 'WhileStatement' ||
      node.type === 'DoWhileStatement' ||
      node.type === 'TryStatement' ||
      node.type === 'CatchClause'
    ) {
      eachChild(node, (child) => visit(child, true));
      return;
    }

    if (node.type === 'AssignmentPattern') {
      visit(node.left, inConditional);
      visit(node.right, true);
      return;
    }

    eachChild(node, (child) => visit(child, inConditional));
  }

  if (Array.isArray(fnNode.params)) {
    for (const param of fnNode.params) visit(param, false);
  }
  visit(fnNode.body, false);
}

const files = collectFiles(srcRoot);
const violations = [];

for (const file of files) {
  const code = fs.readFileSync(file, 'utf8');
  const starts = buildLineStarts(code);
  const lang = file.endsWith('.tsx') ? 'tsx' : 'ts';
  const ast = parseAst(code, { lang });
  const validHosts = collectValidHookHosts(ast);

  function walkTop(node) {
    if (isFunctionLike(node)) {
      checkFunctionBody(node, validHosts, file, starts, violations);
      return;
    }
    const topHook = isHookCall(node);
    if (topHook) {
      const { line, col } = offsetToLineCol(starts, node.start);
      violations.push({
        file,
        line,
        col,
        hookName: topHook.name,
        reason: '禁止在模块顶层调用 Hook',
      });
      if (node.type === 'ChainExpression') return;
    }
    eachChild(node, walkTop);
  }
  walkTop(ast);
}

if (violations.length > 0) {
  console.error(`\n[check-hooks] 检测到 ${violations.length} 处 React Hooks 调用顺序违规：`);
  for (const v of violations) {
    const rel = path.relative(path.resolve(__dirname, '..'), v.file).replace(/\\/g, '/');
    console.error(`  - ${rel}:${v.line}:${v.col}  ${v.hookName}() — ${v.reason}`);
  }
  process.exit(1);
}

console.log(`[check-hooks] 已检查 ${files.length} 个前端源码文件，React Hooks 调用顺序零违规。`);
