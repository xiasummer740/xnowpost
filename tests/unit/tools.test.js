/**
 * 外部工具解析的真实单元测试（直接 import src/engine/tools.js）
 *
 * 注意：这里不假设机器上装了 FFmpeg / edge-tts ——
 * 这两个工具是可选环境依赖，测试只验证「解析逻辑的契约」：
 *   - 永远返回非空字符串（找不到时返回裸命令名，交给 verifyMediaTools 报错）
 *   - 返回绝对路径时，该文件必须真的存在
 *   - ffprobe 与 ffmpeg 同目录（这是 P0-2 修的「正则推导」缺陷的回归测试）
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import fs from 'fs-extra';

import {
  findFFmpeg,
  findFFprobe,
  findEdgeTTS,
  verifyTool,
  verifyMediaTools,
  probeEdgeTTS,
} from '../../src/engine/tools.js';

describe('findFFmpeg / findFFprobe / findEdgeTTS', () => {
  test('三者都返回非空字符串', () => {
    for (const [name, fn] of [['findFFmpeg', findFFmpeg], ['findFFprobe', findFFprobe], ['findEdgeTTS', findEdgeTTS]]) {
      const r = fn();
      assert.equal(typeof r, 'string', `${name} 应返回字符串`);
      assert.ok(r.length > 0, `${name} 不应返回空串`);
    }
  });

  test('返回绝对路径时该文件必须真实存在（不能凭空编路径）', () => {
    for (const [name, fn] of [['findFFmpeg', findFFmpeg], ['findFFprobe', findFFprobe], ['findEdgeTTS', findEdgeTTS]]) {
      const r = fn();
      if (path.isAbsolute(r)) {
        assert.ok(fs.existsSync(r), `${name} 返回了不存在的路径: ${r}`);
      }
    }
  });

  test('ffprobe 应与 ffmpeg 同目录（回归：原先用正则从 ffmpeg 路径推导，回退时静默失效）', () => {
    const ff = findFFmpeg();
    const fp = findFFprobe();
    if (path.isAbsolute(ff) && path.isAbsolute(fp)) {
      assert.equal(
        path.dirname(path.resolve(fp)).toLowerCase(),
        path.dirname(path.resolve(ff)).toLowerCase(),
        `ffprobe 与 ffmpeg 不在同一目录:\n  ffmpeg=${ff}\n  ffprobe=${fp}`
      );
    }
  });

  test('findFFprobe 不会返回把 ffmpeg 简单替换后的假路径', () => {
    const fp = findFFprobe();
    if (path.isAbsolute(fp)) {
      assert.ok(fs.existsSync(fp));
      assert.ok(/ffprobe/i.test(path.basename(fp)), `意外文件名: ${fp}`);
    }
  });

  test('多次调用结果稳定（不依赖随机/时序）', () => {
    assert.equal(findFFmpeg(), findFFmpeg());
    assert.equal(findFFprobe(), findFFprobe());
  });
});

describe('verifyTool', () => {
  test('对不存在的可执行文件返回 ok:false 并带 error，不抛异常', () => {
    const r = verifyTool('definitely-not-a-real-binary-xyz-123');
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, 'string');
    assert.ok(r.error.length > 0);
  });

  test('对真实存在的解释器返回 ok:true 并给出 version 首行', () => {
    // 当前进程可执行文件必然存在且支持 --version
    const r = verifyTool(process.execPath, '--version');
    assert.equal(r.ok, true, `verifyTool 失败: ${r.error}`);
    assert.ok(/v\d+\./.test(r.version), `version 首行异常: ${r.version}`);
  });
});

describe('verifyMediaTools', () => {
  test('返回 ffmpeg / ffprobe / edgeTts 三项，每项含 path 与 ok', () => {
    const t = verifyMediaTools();
    for (const key of ['ffmpeg', 'ffprobe', 'edgeTts']) {
      assert.ok(t[key], `缺少 ${key}`);
      assert.equal(typeof t[key].path, 'string', `${key}.path 应为字符串`);
      assert.equal(typeof t[key].ok, 'boolean', `${key}.ok 应为布尔`);
      if (t[key].ok) {
        assert.ok(fs.existsSync(t[key].path), `${key} 报告可用但路径不存在: ${t[key].path}`);
        assert.equal(typeof t[key].version, 'string');
      } else {
        assert.equal(typeof t[key].error, 'string');
      }
    }
  });

  test('三项结果与单项查找函数一致', () => {
    const t = verifyMediaTools();
    assert.equal(t.ffmpeg.path, findFFmpeg());
    assert.equal(t.ffprobe.path, findFFprobe());
    assert.equal(t.edgeTts.path, findEdgeTTS());
  });
});

describe('findEdgeTTS —— 回归：官方安装器的 AppData/Local/Python3xx 路径', () => {
  /**
   * 2026-12-09 事故：虚拟机里 edge-tts 装在
   *   C:\Users\<user>\AppData\Local\Python311\Scripts\edge-tts.exe
   * （Windows 官方安装器默认位置，**没有 Programs 段**），
   * 旧实现只扫 Programs/Python，扫不到就退回 PATH 裸名，
   * 裸名靠 CreateProcess 补 .exe，冷启动 8.5 秒，撞上 10 秒超时 → 整轮被误杀。
   */
  test('PATH 里能查到 edge-tts 时，必须返回绝对路径而不是裸名', () => {
    const which = spawnSync('where', ['edge-tts'], { encoding: 'utf-8', windowsHide: true });
    const onPath = String(which.stdout || '').trim().split(/\r?\n/)[0];
    if (which.status !== 0 || !onPath) return; // 本机没装 edge-tts，跳过
    const r = findEdgeTTS();
    assert.ok(
      path.isAbsolute(r),
      `PATH 里有 edge-tts（${onPath}）但 findEdgeTTS 返回了裸名 "${r}"`
    );
    assert.ok(fs.existsSync(r), `返回的路径不存在: ${r}`);
  });

  test('AppData/Local/Python3xx/Scripts/edge-tts.exe 真实存在时必须被扫到', () => {
    const home = os.homedir();
    let dirs = [];
    try {
      dirs = fs.readdirSync(path.join(home, 'AppData/Local'))
        .filter(d => /^Python3\d+$/i.test(d))
        .map(d => path.join(home, 'AppData/Local', d, 'Scripts', 'edge-tts.exe'))
        .filter(p => fs.existsSync(p));
    } catch (_) { /* 非 Windows 或无该目录 */ }
    if (dirs.length === 0) return; // 本机不是这种装法，跳过
    const r = findEdgeTTS();
    assert.ok(path.isAbsolute(r), `存在 ${dirs[0]}，但 findEdgeTTS 返回裸名 "${r}"`);
  });
});

describe('verifyTool 超时语义（回归：超时 ≠ 工具损坏）', () => {
  test('自定义短超时能触发 timedOut:true，且 error 说明是负载问题', () => {
    // 用 node 自己当「慢程序」：这个脚本睡 5 秒，必然超过 300ms 预算
    const script = path.join(os.tmpdir(), `xnow-slow-${process.pid}-${Date.now()}.js`);
    fs.writeFileSync(script, 'setTimeout(() => {}, 5000);\n');
    try {
      const r = verifyTool(process.execPath, script, 300);
      assert.equal(r.ok, false);
      assert.equal(r.timedOut, true, `应标记 timedOut，实际: ${JSON.stringify(r)}`);
      assert.ok(/超时/.test(r.error), `error 应说明是超时: ${r.error}`);
      assert.ok(!/退出码/.test(r.error), '不应把它报成退出码问题');
    } finally {
      fs.removeSync(script);
    }
  });

  test('文件不存在时 timedOut 不为 true（不能把 ENOENT 混成超时）', () => {
    const r = verifyTool('definitely-not-a-real-binary-xyz-123');
    assert.equal(r.ok, false);
    assert.notEqual(r.timedOut, true, `ENOENT 被误标为超时: ${JSON.stringify(r)}`);
  });
});

describe('probeEdgeTTS 第二次尝试失败时的错误文案（回归：不能吞掉真实原因）', () => {
  /**
   * 只测「非超时失败必须原样保留原因」这条：
   * 不存在文件 → ENOENT，不是超时，所以第一次就该返回，不进重试。
   * 关键是 error 里要能看出是 ENOENT/退出码，而不是被改写成「两次都超时」。
   */
  test('不存在文件 → ok:false、timedOut 不为 true、error 保留真实原因', () => {
    const r = probeEdgeTTS('C:\\definitely-not-here\\edge-tts.exe', 3000);
    assert.equal(r.ok, false);
    assert.notEqual(r.timedOut, true, `ENOENT 被误标为超时: ${JSON.stringify(r)}`);
    assert.ok(r.error && r.error.length > 0);
    assert.ok(!/两次合成探测都超时/.test(r.error), `真实原因被改写成"都超时": ${r.error}`);
  });
});

describe('verifyMediaTools 可调预算（主进程 UI 线程不能被同步探测冻住）', () => {
  test('传短预算时整体耗时受控，且返回结构不变', () => {
    const t0 = Date.now();
    const t = verifyMediaTools({ verifyTimeoutMs: 3000, probeTimeoutMs: 3000 });
    const cost = Date.now() - t0;
    for (const key of ['ffmpeg', 'ffprobe', 'edgeTts', 'edgeTtsSpeech']) {
      assert.ok(t[key], `缺少 ${key}`);
      assert.equal(typeof t[key].ok, 'boolean', `${key}.ok 应为布尔`);
    }
    // 3 次版本检查 + 1 次探测（超时后重试一次 6s）→ 最坏 ~15s；正常机器几秒内
    assert.ok(cost < 20000, `短预算下仍然跑了 ${cost}ms，超时未生效`);
  });
});
