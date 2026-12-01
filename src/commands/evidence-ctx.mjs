// 证据回验用的文件/git 上下文。从 check.mjs 拆出来：那边被 20KB 提交钩子顶到上限，
// 而这里只做"安全解析路径 + 读文件"，不碰台账、不碰判定，独立成模块不引入第二份实现。
import { readFile } from 'node:fs/promises';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { promises as dnsPromises } from 'node:dns';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import { isChangedLine } from '../observe/git.mjs';
import { readLog } from '../store.mjs';
import { fetchWithRedirects } from './fetch-guard.mjs';

async function readJsonFile(abs) {
  try {
    return { ok: true, value: JSON.parse(await readFile(abs, 'utf8')) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export function makeCtx({ cwd, allowNet, changed, changedUnknown }) {
  // ref 的落点必须在仓库内：resolve 后与仓库根做前缀比较，越界交 null（→ 证据失败）。
  // schema 只拦了段首的 ../；`a/../../etc/x.png` 这种段中 .. 能逃出仓库（审查实测）。
  // 只做词法前缀不够：仓库内的 junction/symlink 可以指向仓库外（Windows junction
  // 无需管理员），所以再对真实路径做一次 containment。
  let realRoot = cwd;
  try {
    realRoot = realpathSync(cwd);
  } catch {
    /* 根目录不存在：下面的词法检查仍会拒绝越界 */
  }
  const safeResolve = (p) => {
    const abs = resolve(cwd, String(p));
    let real = abs;
    try {
      real = realpathSync(abs);
    } catch {
      /* 文件还不存在（fresh 截图/报告）：词法检查足够，后面读取自然失败 */
    }
    const rel = relative(realRoot, real);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    return abs;
  };
  return {
    allowNet,
    lastChangeMs: undefined, // 调用方异步补
    // DNS 归并给 verifyPrecedent 用：公网域名解析进内网段时不算独立来源（审查 2026-11-21）。
    // 只在 precedent 档被调用，而那档需要 --allow-net——离线 check 不碰 DNS。
    lookup: dnsPromises.lookup,
    // git 读不出仓库状态时给一句话，repo 档证据按不成立处理（evidence.mjs 消费）。
    changedUnknown,
    // 先干后证：引用本次新增/修改的行，不能算"仓库里本来就这么做"。
    // 没有这一条，写完代码再补一条 repo 证据就能免掉一次提问。
    isChanged: async (file, from, to) => isChangedLine(changed, file, from, to),
    readRange: async (file, from, to) => {
      const abs = safeResolve(file);
      if (!abs) return null;
      try {
        const text = await readFile(abs, 'utf8');
        return text.split(/\r?\n/).slice(from - 1, to).join('\n');
      } catch {
        return null;
      }
    },
    // 重锚用：行号过期时按断言内容在原文件里找唯一位置（evidence.mjs 的 findAnchor）。
    readWholeFile: async (file) => {
      const abs = safeResolve(file);
      if (!abs) return null;
      try {
        return await readFile(abs, 'utf8');
      } catch {
        return null;
      }
    },
    logEntry: async (ref) => {
      const n = Number(/#(\d+)$/.exec(ref)?.[1]);
      if (!Number.isFinite(n)) return null;
      // 走 store.readLog：log 里有坏行时必须报错，不能把"读坏了"谎报成"这条记录不存在"——
      // 后者会让整份偏好 log 坏掉之后，所有 memory 档证据都安静地失效。
      const entry = (await readLog(cwd))[n - 1];
      if (!entry) return null;
      return [entry.what, entry.why].filter(Boolean).join(' → ');
    },
    statFile: async (p) => {
      const abs = safeResolve(p);
      if (!abs) return null;
      try {
        return { mtimeMs: (await stat(abs)).mtimeMs };
      } catch {
        return null;
      }
    },
    readReport: async (p) => {
      const abs = safeResolve(p);
      if (!abs) return null;
      return (await readJsonFile(abs)).value ?? null;
    },
    // 截图本体的哈希：报告里写了 shot_sha256，这里重算一遍对比——
    // 换一张图或换一份同名报告都会在这一步露馅（落盘链的最后一环）。
    shotHash: async (p) => {
      const abs = safeResolve(p);
      if (!abs) return null;
      try {
        return createHash('sha256').update(await readFile(abs)).digest('hex');
      } catch {
        return null;
      }
    },
    fetch: async (url) => fetchWithRedirects(url, allowNet),
  };
}
