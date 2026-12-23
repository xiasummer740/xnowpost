/**
 * src/media-tools.js 的单元测试（node:test）
 *
 * 铁律：这里**绝不**真的去看 PATH / 真实磁盘上有没有 ffmpeg ——
 * 客户机器、CI 机器、开发机装的东西都不一样，真实探测会让测试随机红。
 * 所有文件系统事实都靠注入的 exists / isFile / readdir / env 伪造。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import {
  findInDirs,
  resolveTool,
  probeMediaTools,
  versionArgs,
} from '../../src/media-tools.js';

// 平台相关后缀：Windows 上候选名会自动补 .exe
const EXE = process.platform === 'win32' ? '.exe' : '';

const norm = (p) => path.normalize(p);
const low = (p) => path.normalize(p).toLowerCase();

// —— 伪造环境：本机实测样本的同款布局（不落真实磁盘）——
// 用拼接避免把形如 C:\Users\<名字> 的绝对路径写进仓库（check-leaks 会当个人路径告警）
const HOME = ['C:', 'Users', 'Tester'].join(path.sep);
const LOCAL = path.join(HOME, 'AppData', 'Local');
const ROAMING = path.join(HOME, 'AppData', 'Roaming');
const WINGET_LINKS = path.join(LOCAL, 'Microsoft', 'WinGet', 'Links');
const WINGET_PACKAGES = path.join(LOCAL, 'Microsoft', 'WinGet', 'Packages');
const PY_BASE = path.join(LOCAL, 'Programs', 'Python');
const PY_SCRIPTS = path.join(PY_BASE, 'Python311', 'Scripts');
const APP_ROOT = 'D:\\apps\\xnowpost';
const RESOURCES = path.join(APP_ROOT, 'resources');
const NO_APP = 'Z:\\no-such-app';

const ENV = {
  USERPROFILE: HOME,
  LOCALAPPDATA: LOCAL,
  APPDATA: ROAMING,
  SystemDrive: 'C:',
  ProgramFiles: 'C:\\Program Files',
  PATH: '',
};

/** 用一组「存在的路径」伪造 exists；大小写敏感开关用来验证「大小写判定交给 exists」 */
function existsFrom(list, { caseInsensitive = true } = {}) {
  const exact = new Set(list.map(norm));
  const lower = new Set(list.map(low));
  return (target) => (caseInsensitive ? lower.has(low(target)) : exact.has(norm(target)));
}

/** 伪造 readdir：只回答给定映射里的目录，其余一律空（绝不碰真实磁盘） */
function readdirFrom(map) {
  const table = new Map(Object.entries(map).map(([dir, entries]) => [low(dir), entries]));
  return (dir) => table.get(low(dir)) || [];
}

/** 常见注入参数 */
function opts(extra = {}) {
  return { appRoot: NO_APP, env: { ...ENV }, exists: () => false, ...extra };
}

describe('findInDirs', () => {
  test('按 dirs 顺序取第一个命中，source 跟随目录条目', () => {
    const a = path.join('C:\\tools\\a', 'ffmpeg.exe');
    const b = path.join('C:\\tools\\b', 'ffmpeg.exe');
    const hit = findInDirs(['ffmpeg.exe'], [{ dir: 'C:\\tools\\b', source: 'path' }, { dir: 'C:\\tools\\a', source: 'common' }], {
      exists: existsFrom([a, b]),
    });
    assert.equal(hit.path, norm(b));
    assert.equal(hit.source, 'path');
  });

  test('同一目录下按 fileNames 顺序取第一个命中', () => {
    const exe = path.join('C:\\tools', 'ffprobe.exe');
    const cmd = path.join('C:\\tools', 'ffprobe.cmd');
    const hit = findInDirs(['ffprobe.exe', 'ffprobe.cmd'], ['C:\\tools'], { exists: existsFrom([exe, cmd]) });
    assert.equal(hit.path, norm(exe));
  });

  test('目录写成字符串时用 opts.source 兜底，缺省为 common', () => {
    const file = path.join('C:\\tools', 'ffmpeg.exe');
    const withSource = findInDirs(['ffmpeg.exe'], ['C:\\tools'], { exists: existsFrom([file]), source: 'bundled' });
    assert.equal(withSource.source, 'bundled');
    const fallback = findInDirs(['ffmpeg.exe'], ['C:\\tools'], { exists: existsFrom([file]) });
    assert.equal(fallback.source, 'common');
  });

  test('空参数 / 全是无效条目时返回 null，不抛', () => {
    const exists = existsFrom([]);
    assert.equal(findInDirs([], ['C:\\tools'], { exists }), null);
    assert.equal(findInDirs(['ffmpeg.exe'], [], { exists }), null);
    assert.equal(findInDirs(['ffmpeg.exe'], [null, 42, '', { noDir: 1 }], { exists }), null);
    assert.equal(findInDirs(null, null), null);
  });

  test('exists 抛异常时按未命中继续找后面的候选，整个调用不抛', () => {
    let calls = 0;
    const exists = (target) => {
      calls += 1;
      if (calls === 1) throw new Error('EPERM: 读不了这个目录');
      return target.toLowerCase().endsWith('ffprobe.exe');
    };
    const hit = findInDirs(['ffmpeg.exe', 'ffprobe.exe'], ['C:\\boom'], { exists });
    assert.equal(hit.path, norm(path.join('C:\\boom', 'ffprobe.exe')));
    assert.equal(calls, 2);
  });

  test('大小写由 exists 决定，模块自己不做大小写归一', () => {
    const onDisk = path.join('C:\\Tools', 'FFMPEG.EXE');
    const insensitive = findInDirs(['ffmpeg.exe'], ['C:\\Tools'], { exists: existsFrom([onDisk]) });
    assert.ok(insensitive, '注入大小写不敏感的 exists 时应命中');
    const sensitive = findInDirs(['ffmpeg.exe'], ['C:\\Tools'], {
      exists: existsFrom([onDisk], { caseInsensitive: false }),
    });
    assert.equal(sensitive, null, '模块不该自己把路径转小写去匹配');
  });

  test('isFile 优先于 exists（防止把同名目录当成可执行文件）', () => {
    const hit = findInDirs(['ffmpeg.exe'], ['C:\\tools'], { exists: () => true, isFile: () => false });
    assert.equal(hit, null);
    const ok = findInDirs(['ffmpeg.exe'], ['C:\\tools'], {
      exists: () => true,
      isFile: (target) => target.toLowerCase().endsWith('ffmpeg.exe'),
    });
    assert.equal(ok.path, norm(path.join('C:\\tools', 'ffmpeg.exe')));
  });
});

describe('resolveTool 的优先级：bundled → PATH → 常见位置', () => {
  test('安装包自带优先于 PATH 与常见位置', () => {
    const bundled = path.join(RESOURCES, 'bin', `ffmpeg${EXE}`);
    const pathDir = path.join('C:\\pathdir');
    const pathExe = path.join(pathDir, `ffmpeg${EXE}`);
    const commonExe = path.join(WINGET_LINKS, `ffmpeg${EXE}`);
    const hit = resolveTool('ffmpeg', opts({
      resourcesPath: RESOURCES,
      env: { ...ENV, PATH: pathDir },
      exists: existsFrom([bundled, pathExe, commonExe]),
    }));
    assert.equal(hit.path, norm(bundled));
    assert.equal(hit.source, 'bundled');
  });

  test('没有自带包时走 PATH', () => {
    const pathDir = path.join('C:\\Program Files\\ffmpeg\\bin');
    const pathExe = path.join(pathDir, `ffmpeg${EXE}`);
    const hit = resolveTool('ffmpeg', opts({
      resourcesPath: RESOURCES,
      env: { ...ENV, PATH: pathDir },
      exists: existsFrom([pathExe]),
    }));
    assert.equal(hit.path, norm(pathExe));
    assert.equal(hit.source, 'path');
  });

  test('PATH 条目带引号 / 尾斜杠 / 空段都能正确拆开', () => {
    const dir = path.join('C:\\Program Files\\ffmpeg\\bin');
    const exe = path.join(dir, `ffmpeg${EXE}`);
    const hit = resolveTool('ffmpeg', opts({
      env: { ...ENV, PATH: `;"${dir}\\";;${path.join('C:\\other')};` },
      exists: existsFrom([exe]),
    }));
    assert.equal(hit.path, norm(exe));
    assert.equal(hit.source, 'path');
  });

  test('PATH 里没有时落到 winget Links（本机实测形态）', () => {
    const exe = path.join(WINGET_LINKS, `ffmpeg${EXE}`);
    const hit = resolveTool('ffmpeg', opts({ env: { ...ENV, PATH: '' }, exists: existsFrom([exe]) }));
    assert.equal(hit.path, norm(exe));
    assert.equal(hit.source, 'common');
  });

  test('edge-tts 落在 Python311\\Scripts（本机实测形态，需要枚举版本目录）', () => {
    const exe = path.join(PY_SCRIPTS, `edge-tts${EXE}`);
    const hit = resolveTool('edge-tts', opts({
      env: { ...ENV, PATH: '' },
      exists: existsFrom([exe]),
      readdir: readdirFrom({ [PY_BASE]: ['Python311'] }),
    }));
    assert.equal(hit.path, norm(exe));
    assert.equal(hit.source, 'common');
  });

  test('未注入 readdir 时不枚举版本目录，结果确定为 null（不碰真实磁盘）', () => {
    const deep = path.join(WINGET_PACKAGES, 'Gyan.FFmpeg_x', 'ffmpeg-7.1-full_build', 'bin', `ffmpeg${EXE}`);
    const hit = resolveTool('ffmpeg', opts({ env: { ...ENV, PATH: '' }, exists: existsFrom([deep]) }));
    assert.equal(hit.path, null);
  });

  // 2026-12-16 VM B 实测：官方安装器的「用户级安装」把版本目录直接放在 %LOCALAPPDATA% 下，
  // 没有 Programs 这一层。首页假红「edge-tts 没有找到」就是这么来的。
  test('edge-tts 落在 %LOCALAPPDATA%\\Python311\\Scripts（无 Programs 层的用户级安装）', () => {
    const exe = path.join(LOCAL, 'Python311', 'Scripts', `edge-tts${EXE}`);
    const hit = resolveTool('edge-tts', opts({
      env: { ...ENV, PATH: '' },
      exists: existsFrom([exe]),
      readdir: readdirFrom({ [LOCAL]: ['Python311', 'Microsoft', 'Temp'] }),
    }));
    assert.equal(hit.path, norm(exe));
    assert.equal(hit.source, 'common');
  });

  test('python 落在 %LOCALAPPDATA%\\Python311 根目录（同一个用户级安装）', () => {
    const exe = path.join(LOCAL, 'Python311', `python${EXE}`);
    const hit = resolveTool('python', opts({
      env: { ...ENV, PATH: '' },
      exists: existsFrom([exe]),
      readdir: readdirFrom({ [LOCAL]: ['Python311', 'Microsoft'] }),
    }));
    assert.equal(hit.path, norm(exe));
  });

  test('注入 readdir 后能枚举 winget Packages 的 <包>/<版本>/bin', () => {
    const pkg = 'Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe';
    const ver = 'ffmpeg-7.1-full_build';
    const exe = path.join(WINGET_PACKAGES, pkg, ver, 'bin', `ffmpeg${EXE}`);
    const hit = resolveTool('ffmpeg', opts({
      env: { ...ENV, PATH: '' },
      exists: existsFrom([exe]),
      readdir: readdirFrom({ [WINGET_PACKAGES]: [pkg, 'Other.Package'], [path.join(WINGET_PACKAGES, pkg)]: [ver] }),
    }));
    assert.equal(hit.path, norm(exe));
    assert.equal(hit.source, 'common');
  });

  test('python 能落在 Python311 根目录', () => {
    const exe = path.join(PY_BASE, 'Python311', `python${EXE}`);
    const hit = resolveTool('python', opts({
      env: { ...ENV, PATH: '' },
      exists: existsFrom([exe]),
      readdir: readdirFrom({ [PY_BASE]: ['Python311'] }),
    }));
    assert.equal(hit.path, norm(exe));
  });

  test('工具名带后缀（ffmpeg.exe / edge_tts）不会拼出 .exe.exe', () => {
    const exe = path.join(WINGET_LINKS, `ffmpeg${EXE}`);
    const hit = resolveTool(`ffmpeg${EXE}`, opts({ env: { ...ENV, PATH: '' }, exists: existsFrom([exe]) }));
    assert.equal(hit.path, norm(exe));
    assert.ok(!/\.exe\.exe$/i.test(hit.path));
  });

  test('四处都没有时返回 { path:null, source:null }，不抛异常', () => {
    const hit = resolveTool('ffprobe', opts({
      resourcesPath: RESOURCES,
      env: { ...ENV, PATH: `C:\\a;C:\\b` },
      exists: () => false,
    }));
    assert.deepEqual(hit, { path: null, source: null });
    assert.deepEqual(resolveTool('', opts()), { path: null, source: null });
  });

  test('开发态用 <appRoot>/resources/bin，打包态用 resourcesPath/bin', () => {
    const devExe = path.join(APP_ROOT, 'resources', 'bin', `ffmpeg${EXE}`);
    const dev = resolveTool('ffmpeg', opts({ appRoot: APP_ROOT, exists: existsFrom([devExe]) }));
    assert.equal(dev.path, norm(devExe));
    assert.equal(dev.source, 'bundled');

    const packedExe = path.join('C:\\Program Files\\XNOWPost\\resources', 'bin', `ffmpeg${EXE}`);
    const packed = resolveTool('ffmpeg', opts({
      resourcesPath: 'C:\\Program Files\\XNOWPost\\resources',
      exists: existsFrom([packedExe]),
    }));
    assert.equal(packed.path, norm(packedExe));
    assert.equal(packed.source, 'bundled');
  });

  test('注入的 exists 全程抛异常也不炸（权限受限的机器）', () => {
    const hit = resolveTool('ffmpeg', opts({ exists: () => { throw new Error('EACCES'); } }));
    assert.deepEqual(hit, { path: null, source: null });
  });
});

describe('probeMediaTools 体检', () => {
  /** 四项全在时的伪造文件清单 */
  function allToolsPresent() {
    return [
      path.join(WINGET_LINKS, `ffmpeg${EXE}`),
      path.join(WINGET_LINKS, `ffprobe${EXE}`),
      path.join(PY_SCRIPTS, `edge-tts${EXE}`),
      path.join(PY_BASE, 'Python311', `python${EXE}`),
    ];
  }
  const pythonReaddir = () => readdirFrom({ [PY_BASE]: ['Python311'] });

  test('四项齐全：ok 为 true、missing 与 hints 均为空', () => {
    const r = probeMediaTools(opts({
      exists: existsFrom(allToolsPresent()),
      readdir: pythonReaddir(),
    }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(r.hints, []);
    for (const key of ['ffmpeg', 'ffprobe', 'edgeTts', 'python']) {
      assert.ok(r[key].path, `${key} 应被解析出来`);
      assert.ok(['bundled', 'path', 'common'].includes(r[key].source), `${key}.source 取值异常`);
    }
  });

  test('只有 ffmpeg + ffprobe 时仍算 ok（配音可选），并给出 pip 提示', () => {
    const files = [
      path.join(WINGET_LINKS, `ffmpeg${EXE}`),
      path.join(WINGET_LINKS, `ffprobe${EXE}`),
    ];
    const r = probeMediaTools(opts({ exists: existsFrom(files) }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.missing, ['edge-tts', 'Python']);
    assert.deepEqual(r.hints.map((h) => h.cmd), ['pip install edge-tts', 'winget install Python.Python.3.12']);
    assert.equal(r.edgeTts.path, null);
    assert.equal(r.edgeTts.source, null);
    assert.equal(r.python.path, null);
  });

  test('缺 ffmpeg 时 ok 为 false，hints 指出 winget 装法', () => {
    const files = [path.join(WINGET_LINKS, `ffprobe${EXE}`)];
    const r = probeMediaTools(opts({ exists: existsFrom(files) }));
    assert.equal(r.ok, false);
    assert.ok(r.missing.includes('FFmpeg'));
    assert.ok(!r.missing.includes('FFprobe'));
    const hint = r.hints.find((h) => h.name === 'ffmpeg');
    assert.equal(hint.cmd, 'winget install Gyan.FFmpeg');
    assert.ok(hint.why.length > 0);
    assert.equal(hint.label, 'FFmpeg');
  });

  test('四项全缺：不抛异常，四条提示的 cmd 都能直接复制执行', () => {
    const r = probeMediaTools(opts({ exists: () => false }));
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, ['FFmpeg', 'FFprobe', 'edge-tts', 'Python']);
    assert.equal(r.hints.length, 4);
    for (const hint of r.hints) {
      assert.equal(typeof hint.cmd, 'string');
      assert.ok(hint.cmd.trim().length > 0, `${hint.name} 的 cmd 不能为空`);
      assert.ok(hint.why.trim().length > 0, `${hint.name} 的 why 不能为空`);
      assert.equal(typeof hint.label, 'string');
      assert.ok(['ffmpeg', 'ffprobe', 'edgeTts', 'python'].includes(hint.name));
    }
    for (const key of ['ffmpeg', 'ffprobe', 'edgeTts', 'python']) {
      assert.deepEqual(r[key], { path: null, source: null });
    }
  });

  test('exists 全程抛异常时仍返回完整结构（客户机器权限受限）', () => {
    const r = probeMediaTools(opts({ exists: () => { throw new Error('EPERM'); } }));
    assert.equal(typeof r.ok, 'boolean');
    assert.equal(r.ok, false);
    assert.equal(r.missing.length, 4);
    assert.equal(r.hints.length, 4);
  });

  test('ok 只由 ffmpeg 与 ffprobe 决定', () => {
    const onlyEdge = [path.join(PY_SCRIPTS, `edge-tts${EXE}`)];
    const r = probeMediaTools(opts({ exists: existsFrom(onlyEdge), readdir: pythonReaddir() }));
    assert.equal(r.ok, false);
    assert.ok(r.edgeTts.path);
    assert.deepEqual(r.missing, ['FFmpeg', 'FFprobe', 'Python']);
  });
});

describe('versionArgs', () => {
  test('四个工具的探针参数完全符合约定', () => {
    assert.deepEqual(versionArgs(), {
      ffmpeg: ['-version'],
      ffprobe: ['-version'],
      edgeTts: ['--version'],
      python: ['--version'],
    });
  });

  test('每次返回新数组，调用方改了不影响下一次', () => {
    const first = versionArgs();
    first.ffmpeg.push('--evil');
    first.edgeTts[0] = '--hacked';
    assert.deepEqual(versionArgs().ffmpeg, ['-version']);
    assert.deepEqual(versionArgs().edgeTts, ['--version']);
  });
});
